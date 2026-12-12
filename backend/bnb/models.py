import re
import uuid
from datetime import datetime, time, timedelta
from decimal import Decimal, ROUND_DOWN
from io import BytesIO
from pathlib import Path

from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.core.files.base import ContentFile
from django.db import IntegrityError, models, transaction
from django.utils import timezone
from django.db.models.signals import post_delete
from django.dispatch import receiver
from django.utils.functional import cached_property
from PIL import Image, ImageOps

from accounts.models import six_digit_code


def branch_photo_path(instance, filename):
    return f"branch_photos/{uuid.uuid4().hex}{Path(filename).suffix.lower()}"


def room_photo_path(instance, filename):
    return f"room_photos/{uuid.uuid4().hex}{Path(filename).suffix.lower()}"


def _client_key_of(name="", phone="", email="", id_number=""):
    """The rollup key a guest maps to — mirrors `clientKey` in the app and the
    clients view's grouping: ID number, then phone digits, email, name.
    Stored on each booking (`Booking.client_key`) so rollups and lookups group
    on an indexed column instead of recomputing the expression per row."""
    idn = (id_number or "").strip().lower().replace("/", "_")
    if idn:
        return f"id:{idn}"
    ph = re.sub(r"\D", "", phone or "")
    if ph:
        return f"ph:{ph}"
    em = (email or "").strip().lower().replace("/", "_")
    if em:
        return f"em:{em}"
    return f"nm:{(name or '').strip().lower().replace('/', '_')}"


class Branch(models.Model):
    """A registered BnB branch. Each branch signs in with its own 6-digit code and password."""

    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        SUSPENDED = "suspended", "Suspended"

    name = models.CharField(
        max_length=120, unique=True,
        error_messages={"unique": "A branch with this name already exists."},
    )
    phone = models.CharField(max_length=20)
    email = models.EmailField(
        unique=True,
        error_messages={"unique": "A branch with this email already exists."},
    )
    location = models.CharField(max_length=255)
    code = models.CharField(
        "6-digit login code", max_length=6, unique=True, validators=[six_digit_code],
        error_messages={"unique": "This code is already taken. Please choose another one."},
    )
    password = models.CharField(max_length=128)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.ACTIVE)
    photo = models.ImageField("profile picture", upload_to=branch_photo_path, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.name} ({self.code})"

    def set_password(self, raw_password):
        self.password = make_password(raw_password)

    def check_password(self, raw_password):
        return check_password(raw_password, self.password)

    def reception_account(self):
        """The branch's shared front-desk account — the desk computer signs in
        with the shop's own code and password, so reception needs no personal
        employee account. A real user row backs it (receptionist role, this
        branch) so tills, receipts and chats attribute work to it; created
        lazily on first desk sign-in and removed with the branch."""
        from accounts.models import User, free_signin_code
        desk = getattr(self, "reception_user", None)
        if desk is None:
            try:
                desk = User.objects.create_user(
                    code=free_signin_code(), password=None,
                    first_name=self.name, last_name="Reception",
                    email=f"desk-{self.code}@haven.local", phone=self.phone,
                    role=User.Role.BRANCH_RECEPTIONIST, status=User.Status.ACTIVE,
                    branch=self, reception_of=self,
                )
            except IntegrityError:
                # A racing sign-in provisioned the desk first — reuse it.
                desk = User.objects.get(reception_of=self)
        return desk


class BranchSettings(models.Model):
    """Per-branch configuration the branch manager edits — the ways guests can pay
    and the channels the branch uses to reach them. One row per branch, created
    lazily the first time settings are saved."""

    branch = models.OneToOneField(Branch, on_delete=models.CASCADE, related_name="settings")

    # Payments — which methods the front desk accepts, plus the details to pay to.
    mpesa_enabled = models.BooleanField("accept M-Pesa", default=True)
    mpesa_till = models.CharField("till or paybill number", max_length=20, blank=True)
    mpesa_account = models.CharField("paybill account reference", max_length=40, blank=True)
    cash_enabled = models.BooleanField("accept cash", default=True)
    card_enabled = models.BooleanField("accept card payments", default=True)
    withdrawal_enabled = models.BooleanField("accept withdrawals", default=False)
    # When on, withdrawal collections count as cash in the till and reports;
    # off, they stand on their own channel column and statement.
    withdrawal_as_cash = models.BooleanField("count withdrawals as cash", default=False)
    bank_enabled = models.BooleanField("accept bank transfers", default=False)
    bank_name = models.CharField(max_length=80, blank=True)
    bank_account_name = models.CharField(max_length=120, blank=True)
    bank_account_number = models.CharField(max_length=40, blank=True)

    # Payment API keys — credentials for each provider the branch bills through.
    mpesa_consumer_key = models.CharField("M-Pesa consumer key", max_length=120, blank=True)
    mpesa_consumer_secret = models.CharField("M-Pesa consumer secret", max_length=120, blank=True)
    mpesa_passkey = models.CharField("M-Pesa passkey", max_length=120, blank=True)
    card_api_key = models.CharField("card processor API key", max_length=120, blank=True)
    card_api_secret = models.CharField("card processor API secret", max_length=120, blank=True)

    # Communications — which channels guest messages go out on.
    email_enabled = models.BooleanField("email guests", default=True)
    sms_enabled = models.BooleanField("text guests (SMS)", default=False)
    sms_sender_id = models.CharField("SMS sender name", max_length=11, blank=True)
    whatsapp_enabled = models.BooleanField("WhatsApp guests", default=False)
    whatsapp_number = models.CharField(max_length=20, blank=True)

    # Communications API keys — credentials for each messaging channel.
    email_api_key = models.CharField("email service API key", max_length=120, blank=True)
    sms_api_key = models.CharField("SMS provider API key", max_length=120, blank=True)
    sms_api_username = models.CharField("SMS provider username", max_length=60, blank=True)
    whatsapp_api_key = models.CharField("WhatsApp API key", max_length=120, blank=True)

    # Guest messages — a drafted template per trigger, keyed by trigger slug.
    message_templates = models.JSONField("guest message drafts", default=dict, blank=True)

    # Branch hours — opening/closing and the guest check-in / check-out window.
    opens_at = models.TimeField("opening time", null=True, blank=True)
    closes_at = models.TimeField("closing time", null=True, blank=True)
    checkin_from = models.TimeField("earliest guest check-in", null=True, blank=True)
    checkout_by = models.TimeField("latest guest check-out", null=True, blank=True)

    # Staff shift — the expected clock-in/out window and the roles it applies to.
    shift_clock_in = models.TimeField("shift clock-in", null=True, blank=True)
    shift_clock_out = models.TimeField("shift clock-out", null=True, blank=True)
    shift_roles = models.JSONField("roles affected by shifts", default=list, blank=True)

    # Billing — whether a rate agreed at the desk may undercut the room's card.
    # On: every billed night uses the room's listed price and agreed desk rates
    # are ignored. Off (default): an agreed rate covers the booking's nights.
    listed_prices_only = models.BooleanField("bill stays at listed prices only", default=False)

    # Appearance — the workspace theme picked for each staff role.
    role_themes = models.JSONField("theme per role", default=dict, blank=True)

    # Google Sheets sync — a live copy of the branch's register pushed to the
    # branch's own spreadsheet through a Google Apps Script web app. `sheet_url`
    # is the spreadsheet's link (or bare ID) the script writes to;
    # `sheet_webapp_url` is the deployed web app the system POSTs snapshots to,
    # authenticated by the shared `sheet_token`.
    sheet_sync_enabled = models.BooleanField("sync this branch to Google Sheets", default=False)
    sheet_url = models.CharField("Google Sheet link or ID", max_length=255, blank=True)
    sheet_webapp_url = models.CharField("Apps Script web app URL", max_length=255, blank=True)
    sheet_token = models.CharField("sheet sync secret", max_length=64, blank=True)
    sheet_dirty = models.BooleanField("data changed since the last sheet push", default=False)
    sheet_dirty_at = models.DateTimeField("newest unsynced change", null=True, blank=True)
    sheet_last_synced_at = models.DateTimeField("last successful sheet push", null=True, blank=True)
    sheet_last_error = models.CharField("last sheet sync error", max_length=255, blank=True)

    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"{self.branch.name} settings"


class Room(models.Model):
    """A rentable room registered under a BnB branch."""

    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        MAINTENANCE = "maintenance", "Under maintenance"
        SUSPENDED = "suspended", "Suspended"

    class Type(models.TextChoices):
        SINGLE = "single", "Single"
        DOUBLE = "double", "Double"
        TWIN = "twin", "Twin"
        QUEEN = "queen", "Queen"
        KING = "king", "King"
        DELUXE = "deluxe", "Deluxe"
        EXECUTIVE = "executive", "Executive"
        SUITE = "suite", "Suite"
        FAMILY = "family", "Family"
        CONFERENCE_HALL = "conference_hall", "Conference Hall"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="rooms")
    name = models.CharField("room name or number", max_length=60)
    room_type = models.CharField(max_length=20, choices=Type.choices, default=Type.DOUBLE)
    capacity = models.PositiveSmallIntegerField("guest capacity", default=2)
    price = models.DecimalField("nightly rate", max_digits=10, decimal_places=2)
    day_rest_price = models.DecimalField(
        "flat day-rest rate", max_digits=10, decimal_places=2, null=True, blank=True,
        help_text="What a day rest bills — blank falls back to the nightly rate.",
    )
    commission = models.DecimalField(
        "commission per day", max_digits=10, decimal_places=2, null=True, blank=True,
        help_text="Commission this room pays out for each booked day — blank means none.",
    )
    description = models.TextField(blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.ACTIVE)
    status_reason = models.CharField("suspension or maintenance reason", max_length=255, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(fields=["branch", "name"], name="unique_room_name_per_branch"),
        ]

    def __str__(self):
        return f"{self.name} · {self.branch.name}"


def _jpeg(raw, max_side, quality):
    """Re-encodes an uploaded picture as a progressive JPEG capped at `max_side` px."""
    img = Image.open(BytesIO(raw))
    img = ImageOps.exif_transpose(img).convert("RGB")
    img.thumbnail((max_side, max_side))
    out = BytesIO()
    img.save(out, "JPEG", quality=quality, optimize=True, progressive=True)
    return ContentFile(out.getvalue())


class RoomPhoto(models.Model):
    """One picture of a room; position 0 is the main image shown everywhere."""

    IMAGE_SIDE = 1280
    THUMB_SIDE = 360

    room = models.ForeignKey(Room, on_delete=models.CASCADE, related_name="photos")
    image = models.ImageField(upload_to=room_photo_path)
    thumb = models.ImageField(upload_to=room_photo_path, blank=True)
    position = models.PositiveSmallIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["position", "created_at"]

    def __str__(self):
        return f"{self.room.name} photo #{self.position + 1}"

    @classmethod
    def add(cls, room, uploaded, position):
        raw = uploaded.read()
        photo = cls(room=room, position=position)
        stem = uuid.uuid4().hex
        photo.image.save(f"{stem}.jpg", _jpeg(raw, cls.IMAGE_SIDE, 80), save=False)
        photo.thumb.save(f"{stem}_t.jpg", _jpeg(raw, cls.THUMB_SIDE, 75), save=False)
        photo.save()
        return photo


@receiver(post_delete, sender=RoomPhoto)
def _delete_room_photo_files(sender, instance, **kwargs):
    for field in (instance.image, instance.thumb):
        if field:
            field.delete(save=False)


class RoomActivity(models.Model):
    """Work carried out on rooms — a cleaning, repair, fumigation or setup job
    the branch manager logs with the rooms it touched and its total price."""

    class Category(models.TextChoices):
        CLEANING = "cleaning", "Cleaning"
        MAINTENANCE = "maintenance", "Maintenance & repairs"
        RENOVATION = "renovation", "Renovation"
        PEST_CONTROL = "pest_control", "Pest control"
        INSPECTION = "inspection", "Inspection"
        SETUP = "setup", "Room setup"
        OTHER = "other", "Other"

    class PaymentStatus(models.TextChoices):
        PENDING = "pending", "Not paid"
        PAID = "paid", "Paid"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="room_activities")
    category = models.CharField(max_length=20, choices=Category.choices, default=Category.OTHER)
    name = models.CharField("activity name", max_length=120)
    description = models.TextField(blank=True)
    rooms = models.ManyToManyField(Room, related_name="activities")
    amount = models.DecimalField("total price", max_digits=12, decimal_places=2)
    # 'paid' doubles the activity as a branch expense; 'pending' is a plain activity record.
    payment_status = models.CharField(
        "payment status", max_length=10, choices=PaymentStatus.choices, default=PaymentStatus.PENDING
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="room_activities_recorded",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["branch", "-created_at"], name="ract_branch_created"),
        ]

    def __str__(self):
        return f"{self.name} · {self.branch.name}"

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        self.sync_expense()

    def sync_expense(self):
        """A paid activity doubles as a branch expense — the 'Room activity'
        category, named after the activity itself. An unpaid one keeps no
        expense record, so it never shows on the Expense page."""
        expense = self.expenses.first()
        if self.payment_status == self.PaymentStatus.PAID:
            if expense is None:
                # Tie the spend to the branch's open till session when there is one.
                session = TillSession.objects.filter(branch=self.branch, closed_at__isnull=True).first()
                Expense.objects.create(
                    branch=self.branch,
                    session=session,
                    activity=self,
                    category=Expense.Category.ACTIVITY,
                    name=self.name,
                    amount=self.amount,
                    payment_status=Expense.PaymentStatus.PAID,
                    created_by=self.created_by,
                )
            else:
                expense.name = self.name
                expense.amount = self.amount
                if expense.branch_id != self.branch_id:
                    expense.branch = self.branch
                    expense.session = None  # a till session belongs to the old branch
                expense.save(update_fields=["name", "amount", "branch", "session"])
        elif expense is not None:
            expense.delete()


class Booking(models.Model):
    """A guest reservation or an active stay against a room of a BnB branch."""

    class Kind(models.TextChoices):
        RESERVATION = "reservation", "Reservation"
        STAY = "stay", "Walk-in stay"
        DAY_REST = "day_rest", "Day rest"

    class Status(models.TextChoices):
        RESERVED = "reserved", "Reserved"
        OCCUPIED = "occupied", "Occupied"
        COMPLETED = "completed", "Completed"
        # Checked out while still owing — the balance stays on the client's
        # account until a payment settles it back to completed.
        CREDIT = "credit", "Out on credit"
        CANCELLED = "cancelled", "Cancelled"

    class IdType(models.TextChoices):
        NATIONAL_ID = "national_id", "National ID"
        PASSPORT = "passport", "Passport"
        DRIVING_LICENCE = "driving_licence", "Driving licence"
        OTHER = "other", "Other"

    # Statuses that block the room for the booking's period.
    ACTIVE_STATUSES = {Status.RESERVED, Status.OCCUPIED}

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="bookings")
    # Reservations may be booked without a room — allocation happens later at check-in.
    room = models.ForeignKey(Room, on_delete=models.CASCADE, related_name="bookings", null=True, blank=True)
    guest_name = models.CharField(max_length=120)
    guest_phone = models.CharField(max_length=20, blank=True)
    guest_email = models.EmailField(blank=True)
    guest_id_type = models.CharField("ID document type", max_length=20, choices=IdType.choices, blank=True)
    guest_id_number = models.CharField("ID / passport number", max_length=40, blank=True)
    guest_nationality = models.CharField(max_length=60, blank=True)
    guests = models.PositiveSmallIntegerField("number of guests", default=1)
    guest_notes = models.TextField("special requests and notes", blank=True)
    # The clients-rollup key derived from the guest fields — maintained on save
    # so the directory and `?client=` filter group/filter on an indexed column
    # instead of a per-row REGEXP_REPLACE + CASE expression.
    client_key = models.CharField(max_length=180, db_index=True, editable=False)
    kind = models.CharField(max_length=20, choices=Kind.choices)
    status = models.CharField(max_length=20, choices=Status.choices)
    start = models.DateTimeField("move-in / check-in")
    end = models.DateTimeField("check-out")
    # When the guest really left — set at checkout. An early-departure refund
    # shortens `end` to it; leaving late is just a record of the departure —
    # the booked span only grows when the desk extends the stay.
    actual_end = models.DateTimeField("actual check-out", null=True, blank=True)
    # The booked check-out an early departure repriced away — kept so an
    # accidental checkout's re-check-in puts the stay's original span back.
    pre_checkout_end = models.DateTimeField("booked check-out before an early departure", null=True, blank=True, editable=False)
    deposit = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    tax_reference = models.CharField("tax invoice / reference code", max_length=64, blank=True)
    rate = models.DecimalField(
        "agreed room rate", max_digits=10, decimal_places=2, null=True, blank=True,
        help_text="The rate settled at the desk — a stay's nightly rate, a day rest's flat charge. Blank bills the room's listed price.",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="bookings_taken",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-start"]
        indexes = [
            # Branch boards filter on status and order by check-in.
            models.Index(fields=["branch", "status", "-start"], name="booking_branch_status_start"),
            # Overlap checks hunt live bookings covering a period on one room.
            models.Index(fields=["room", "status", "start", "end"], name="booking_room_period"),
            # Unfiltered branch lists (client directory, recent history) order
            # by -start with no status bound — filesort without this.
            models.Index(fields=["branch", "-start"], name="booking_branch_start"),
            # Till bucketing and `created_from`/`created_to` windows range on
            # created_at inside one branch.
            models.Index(fields=["branch", "created_at"], name="booking_branch_created"),
        ]

    # Derived-value memos — the money/billing properties feed off each other, so
    # one serialized booking used to recompute the same room/payment walks ~8x.
    # They're cached per instance; `_clear_prefetch` drops these names alongside
    # the prefetch cache whenever a write path mutates the booking.
    DERIVED_MEMO = (
        "billed_nights", "bill_total", "earned_total", "tax_vat",
        "_money", "paid_total", "earned_paid", "due_total", "held_total",
        "_voucher_offset",
    )

    def save(self, *args, **kwargs):
        self.client_key = _client_key_of(
            self.guest_name, self.guest_phone, self.guest_email, self.guest_id_number
        )
        super().save(*args, **kwargs)

    def __str__(self):
        where = self.room.name if self.room_id else "room not yet allocated"
        return f"{self.guest_name} · {where} ({self.get_status_display()})"

    @property
    def listed_only(self):
        """The branch's 'listed prices only' billing switch — on, an agreed
        `rate` is ignored and every billed night prices at the room's card."""
        settings = getattr(self.branch, "settings", None)
        return bool(settings and settings.listed_prices_only)

    @property
    def nightly_rate(self):
        """The stay's effective nightly rate — the agreed `rate` unless blank
        or the branch bills listed prices only."""
        if self.room_id and (self.listed_only or self.rate is None):
            return self.room.price
        return self.rate if self.rate is not None else Decimal(0)

    def _rate_or_listed(self, room, rate, listed):
        """`rate` agreed at the desk unless blank or the branch bills listed
        prices only — `listed` is the caller's card-price lookup for `room`."""
        return rate if rate is not None and not self.listed_only else (
            listed(room) if room else Decimal(0))

    @cached_property
    def billed_nights(self):
        """Nights the stay bills for — the booked span. A stay past checkout
        never adds nights on its own: the next day is only accounted once the
        desk proceeds or extends the stay, which pushes `end` out."""
        from math import ceil
        return max(1, ceil((self.end - self.start).total_seconds() / 86400))

    @cached_property
    def bill_total(self):
        """Estimated charge — every distinct room × its billed nights; a companion's own
        period overrides the booking's, and a shared room bills for the longest stay.
        A day rest is a flat rate per room whatever the
        hours — the room's own day-rest rate when it has one, the nightly rate
        otherwise. An agreed `rate` settled at the desk replaces the listed price
        for that room's booked nights — unless the branch bills listed prices
        only, which prices every room at its card."""
        from math import ceil
        day_rest = self.kind == Booking.Kind.DAY_REST

        def listed(room):
            return (room.day_rest_price or room.price) if day_rest else room.price

        days, prices = {}, {}
        if self.room_id:
            days[self.room_id] = 1 if day_rest else max(
                1, ceil((self.end - self.start).total_seconds() / 86400))
            prices[self.room_id] = self._rate_or_listed(self.room, self.rate, listed)
        # A companion's own span can't bill past the moment the stay actually
        # closed — `actual_end` on a finished stay, `_repriced_end` while
        # `settle_at` projects a checkout.
        cap = self.actual_end or self.__dict__.get("_repriced_end")
        for c in self.companions.all():
            if not c.room_id:
                continue
            s, e = c.start or self.start, c.end or self.end
            if cap and e > cap:
                e = cap
            d = 1 if day_rest else max(0, ceil((e - s).total_seconds() / 86400))
            days[c.room_id] = max(days.get(c.room_id, 0), d)
            prices[c.room_id] = self._rate_or_listed(c.room, c.rate, listed)
        rooms_total = sum(prices.get(rid, Decimal(0)) * n for rid, n in days.items())
        # Extra packages bill on top of the rooms — the snapshot price on each row.
        return rooms_total + sum(p.amount for p in self.extra_packages.all())

    @cached_property
    def earned_total(self):
        """The bill on the account — a stay owes what the desk wrote: the
        booked span plus its packages. Nothing accrues night by night on its
        own — the next day's charge only exists once the desk proceeds or
        extends the stay, so a stay past checkout keeps standing on its
        booked bill while flagged overdue. An early departure repriced the
        bill to the nights slept at checkout; a stay not yet started owes
        only its sold packages; a cancelled stay owes nothing — money left
        on it is all held."""
        if self.status == Booking.Status.CANCELLED:
            return Decimal(0)
        if self.status == Booking.Status.RESERVED:
            # Reserved earns nothing yet — only packages already sold on it.
            return sum((p.amount for p in self.extra_packages.all()), Decimal(0))
        return self.bill_total

    def settle_at(self, now):
        """`(earned, settled, held)` as they'll stand once the stay closes at
        `now` — an early departure reprices `end` to the leaving moment, so
        the bill shrinks to the nights slept; leaving at or past `end`
        stands on the full booked bill. `held` is the advance that releases
        — net of money vouchers already carried off. `end` is restored
        afterwards."""
        end = self.end
        try:
            if self.kind != Booking.Kind.DAY_REST and self.start < now < end:
                self.end = now
                self._repriced_end = now
            for key in self.DERIVED_MEMO:
                self.__dict__.pop(key, None)
            return self.earned_total, self.earned_paid, self.held_total
        finally:
            self.end = end
            self.__dict__.pop("_repriced_end", None)
            for key in self.DERIVED_MEMO:
                self.__dict__.pop(key, None)

    @cached_property
    def tax_vat(self):
        """The 16% VAT inside this booking's bill — a bill carrying a tax
        reference (the eTIMS/invoice code) has its VAT share invoiced already,
        so that share counts as settled. Rates are VAT-inclusive, so the tax
        is 16/116 of the bill."""
        if not self.tax_reference:
            return Decimal(0)
        return (self.bill_total * 16 / 116).quantize(Decimal("0.01"))

    @cached_property
    def _money(self):
        """Deposit + every recorded payment — cash actually moved. Nulled
        payments stay on the ledger for audit but count as no money."""
        return (self.deposit or 0) + sum(
            p.amount for p in self.payments.all() if p.voided_at is None
        )

    @cached_property
    def paid_total(self):
        """Money settled — the reservation deposit, every recorded payment, and
        the VAT share of a referenced bill. The tax share tops up what's still
        owing, never past the bill itself — money already covering the bill
        holds the VAT inside itself."""
        money = self._money
        return money + min(self.tax_vat, max(self.bill_total - money, Decimal(0)))

    @cached_property
    def earned_paid(self):
        """Money settled against the billed account — the same rule as
        `paid_total`, only the VAT top-up stops at what's billed."""
        money = self._money
        return money + min(self.tax_vat, max(self.earned_total - money, Decimal(0)))

    @cached_property
    def due_total(self):
        """Owed on the bill — what's billed past what's settled."""
        return max(self.earned_total - self.earned_paid, Decimal(0))

    @cached_property
    def _voucher_offset(self):
        """Money already released out of this booking's payments into client
        credit. A 'credit' voucher (cancellation, room change) carries its
        slice off the booking for good; an 'advance' voucher (the checkout's
        kept advance) counts only once redeemed — while it's outstanding the
        held money on this booking is what backs it."""
        return sum(
            (v.amount for v in self.vouchers.all()
             if v.kind == Voucher.Kind.CREDIT or v.redeemed_at is not None),
            Decimal(0),
        )

    @cached_property
    def held_total(self):
        """Advance held — money settled past the bill, net of what vouchers
        already carried off so the same cash can't release twice. On an
        early checkout the bill reprices to the nights slept and the
        released advance pays the guest back or stays with the house."""
        return max(
            self.earned_paid - self.earned_total - self._voucher_offset,
            Decimal(0),
        )

    @property
    def next_boundary_nights(self):
        """Nights that stretch the stay to the next checkout boundary past
        now — what a proceed adds whether or not the money covers them; 0
        on stays that can't proceed at all (not in house, a day rest, or
        no room to bill against)."""
        from math import ceil
        if (
            self.status != Booking.Status.OCCUPIED
            or self.kind == Booking.Kind.DAY_REST
            or not self.room_id
        ):
            return 0
        return max(1, ceil((timezone.now() - self.end).total_seconds() / 86400))

    @property
    def proceed_nights(self):
        """How many nights the held advance buys to reach the next checkout
        boundary — 0 when the stay can't proceed on its own money. Nights
        slept past checkout aren't billed until the extension pulls them
        inside the booked span at the agreed rate, so coverage is judged on
        the bill after the extension, not the one showing now."""
        needed = self.next_boundary_nights
        if not needed:
            return 0
        end = self.end
        try:
            self.end = end + timedelta(days=needed)
            # The derived totals memoize — drop them so the check reprices
            # under the extended stay, and again once `end` is restored.
            for key in self.DERIVED_MEMO:
                self.__dict__.pop(key, None)
            # Only the unencumbered money can pay for the extension — a
            # voucher already claimed its slice of the overpayment.
            return needed if self.earned_total <= self.earned_paid - self._voucher_offset else 0
        finally:
            self.end = end
            for key in self.DERIVED_MEMO:
                self.__dict__.pop(key, None)


class BookingGuest(models.Model):
    """An extra guest on a booking — the booking's own `guest_*` fields hold the primary
    guest, so a booking for N people has N-1 companions."""

    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="companions")
    name = models.CharField(max_length=120)
    phone = models.CharField(max_length=20, blank=True)
    email = models.EmailField(blank=True)
    id_type = models.CharField("ID document type", max_length=20, choices=Booking.IdType.choices, blank=True)
    id_number = models.CharField("ID / passport number", max_length=40, blank=True)
    nationality = models.CharField(max_length=60, blank=True)
    notes = models.TextField("special requests and notes", blank=True)
    room = models.ForeignKey(
        Room, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="companion_bookings",
        help_text="This guest's own room — empty means they share the booking's main room.",
    )
    start = models.DateTimeField("this guest's check-in — blank follows the booking", null=True, blank=True)
    end = models.DateTimeField("this guest's check-out — blank follows the booking", null=True, blank=True)
    rate = models.DecimalField(
        "agreed room rate", max_digits=10, decimal_places=2, null=True, blank=True,
        help_text="This guest's own room rate — blank bills the room's listed price.",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]

    def __str__(self):
        return f"{self.name} · {self.booking}"


class BookingPackage(models.Model):
    """An extra package sold on a booking — a meal, hire or tour added at
    registration. The name and price are snapshotted so later catalogue edits
    don't rewrite the guest's bill. `companion` null means the package is for
    the booking's main guest."""

    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="extra_packages")
    companion = models.ForeignKey(
        BookingGuest, on_delete=models.SET_NULL, null=True, blank=True, related_name="extra_packages"
    )
    package = models.ForeignKey(
        "ExtraPackage", on_delete=models.SET_NULL, null=True, related_name="sales"
    )
    name = models.CharField("package name when sold", max_length=120)
    amount = models.DecimalField("price when sold", max_digits=10, decimal_places=2)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]

    def __str__(self):
        return f"{self.name} · {self.booking}"


def ticket_attachment_path(instance, filename):
    return f"ticket_files/{uuid.uuid4().hex}{Path(filename).suffix.lower()}"


class Ticket(models.Model):
    """A work ticket raised at a branch — maintenance, housekeeping, guest requests and more."""

    class Category(models.TextChoices):
        MAINTENANCE = "maintenance", "Maintenance"
        HOUSEKEEPING = "housekeeping", "Housekeeping"
        GUEST_REQUEST = "guest_request", "Guest request"
        COMPLAINT = "complaint", "Complaint"
        IT_SYSTEM = "it_system", "IT/System"
        INVENTORY = "inventory", "Inventory"
        OTHER = "other", "Other"

    class Priority(models.TextChoices):
        LOW = "low", "Low"
        MEDIUM = "medium", "Medium"
        HIGH = "high", "High"
        URGENT = "urgent", "Urgent"

    class Status(models.TextChoices):
        OPEN = "open", "Open"
        ASSIGNED = "assigned", "Assigned"
        IN_PROGRESS = "in_progress", "In progress"
        ON_HOLD = "on_hold", "On hold"
        RESOLVED = "resolved", "Resolved"
        CLOSED = "closed", "Closed"
        REOPENED = "reopened", "Reopened"

    class Source(models.TextChoices):
        RECEPTION = "reception", "Reception"
        PHONE = "phone", "Phone"
        GUEST_PORTAL = "guest_portal", "Guest portal"
        HOUSEKEEPING_APP = "housekeeping_app", "Housekeeping app"
        OTHER = "other", "Other"

    # Statuses that mean the work is done — `resolved_at` tracks when it finished.
    DONE_STATUSES = {Status.RESOLVED, Status.CLOSED}

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="tickets")
    number = models.CharField("ticket number", max_length=12, unique=True, null=True, editable=False)
    title = models.CharField(max_length=160)
    description = models.TextField(blank=True)
    category = models.CharField(max_length=20, choices=Category.choices, default=Category.MAINTENANCE)
    priority = models.CharField(max_length=10, choices=Priority.choices, default=Priority.MEDIUM)
    status = models.CharField(max_length=15, choices=Status.choices, default=Status.OPEN)
    # Where the issue is — a specific room, or free text for common areas like "Lobby".
    room = models.ForeignKey(
        Room, on_delete=models.SET_NULL, null=True, blank=True, related_name="tickets"
    )
    location = models.CharField("location or common area", max_length=120, blank=True)
    # Optional link to a stay — fills in the related guest for guest-related tickets.
    booking = models.ForeignKey(
        Booking, on_delete=models.SET_NULL, null=True, blank=True, related_name="tickets"
    )
    # Who flagged it — the staff member who logged it, plus free text for a guest/contractor.
    reported_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="tickets_reported",
    )
    reporter_name = models.CharField("reported by (guest or visitor)", max_length=120, blank=True)
    source = models.CharField(max_length=20, choices=Source.choices, default=Source.RECEPTION)
    # Who's fixing it — a staff member or a free-text external contractor.
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="tickets_assigned",
    )
    assignee_name = models.CharField("external contractor", max_length=120, blank=True)
    due = models.DateField("due date", null=True, blank=True)
    # Details collected by the status-change popup forms on the tickets board.
    supplier_name = models.CharField("supplier name", max_length=120, blank=True)
    supplier_phone = models.CharField("supplier phone", max_length=30, blank=True)
    started_on = models.DateField("work started on", null=True, blank=True)
    hold_reason = models.CharField("hold reason", max_length=200, blank=True)
    held_on = models.DateField("put on hold on", null=True, blank=True)
    labour_cost = models.DecimalField("labour cost", max_digits=10, decimal_places=2, null=True, blank=True)
    payment_ref = models.CharField("payment reference", max_length=60, blank=True)
    reopen_reason = models.CharField("reopen reason", max_length=200, blank=True)
    reopened_on = models.DateField("reopened on", null=True, blank=True)
    resolved_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            # The tickets board is a branch-scoped list filtered by status.
            models.Index(fields=["branch", "status", "-created_at"], name="ticket_branch_status"),
        ]

    def __str__(self):
        return f"{self.number or 'TCK-????'} · {self.title}"

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        if self.number is None:
            # Numbers come from the row id, so they only exist after the first save.
            self.number = f"TCK-{self.pk:04d}"
            super().save(update_fields=["number"])


class TicketItem(models.Model):
    """A part or material used to resolve a ticket — each row has a name and unit price."""

    ticket = models.ForeignKey(Ticket, on_delete=models.CASCADE, related_name="items")
    name = models.CharField(max_length=160)
    price = models.DecimalField(max_digits=10, decimal_places=2)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]

    def __str__(self):
        return f"{self.name} · {self.ticket}"


class TicketAttachment(models.Model):
    """A photo, video or document attached to a ticket; `name` keeps the original filename."""

    ticket = models.ForeignKey(Ticket, on_delete=models.CASCADE, related_name="attachments")
    file = models.FileField(upload_to=ticket_attachment_path)
    name = models.CharField(max_length=160, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]

    def __str__(self):
        return f"{self.name or 'file'} · {self.ticket}"


@receiver(post_delete, sender=TicketAttachment)
def _delete_ticket_attachment_file(sender, instance, **kwargs):
    if instance.file:
        instance.file.delete(save=False)


class BookingPayment(models.Model):
    """Money received for a booking — one row per payment, so guests can each pay their own
    share. `companion` null means the payment was made by the main guest."""

    class Method(models.TextChoices):
        MPESA = "mpesa", "M-Pesa"
        CASH = "cash", "Cash"
        VISA = "visa", "Visa"
        BANK = "bank", "Bank transfer"
        WITHDRAWAL = "withdrawal", "Withdrawal"
        OTHER = "other", "Other"
        # Not a money channel — a zero-amount marker that the guest pays later.
        LATER = "later", "Pay later"
        # Not a money channel either — house-held client credit redeeming onto
        # the bill (a voucher the guest carried from an earlier stay).
        VOUCHER = "voucher", "Advance credit"
        # A zero-amount marker too — a charge settled from the balance the
        # booking already holds (an overpayment, or credit just redeemed on it).
        BALANCE = "balance", "Held balance"

    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="payments")
    companion = models.ForeignKey(
        BookingGuest, on_delete=models.SET_NULL, null=True, blank=True, related_name="payments"
    )
    amount = models.DecimalField(max_digits=10, decimal_places=2)
    method = models.CharField(max_length=20, choices=Method.choices)
    receipt_number = models.CharField("receipt number", max_length=12, unique=True, null=True, editable=False)
    reference = models.CharField("receipt or transaction reference", max_length=60, blank=True)
    # A free-text desk note on the payment — e.g. who the money came through.
    note = models.CharField(max_length=200, blank=True)
    # When the money actually moved — blank means it was paid as it was recorded.
    paid_at = models.DateTimeField("time the payment was made", null=True, blank=True)
    # Money collected while the booking is still `reserved` — the reservation's prepayment.
    prepayment = models.BooleanField("paid ahead as a reservation prepayment", default=False)
    # Nights this payment stretched the stay by — stamped by an extending
    # `pay` call on its first leg, so nulling the payment can pull the
    # nights back off the checkout.
    extended_nights = models.PositiveSmallIntegerField("nights this payment extended the stay", default=0)
    # The package sale this payment collected — set when `add-package` takes
    # the money in the same call, so nulling the payment takes the sale off
    # the bill too.
    package = models.OneToOneField(
        "BookingPackage", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="payment",
    )
    # A nulled payment — voided by the branch manager, it stops counting as
    # money everywhere but stays on record with who nulled it and why.
    voided_at = models.DateTimeField("when the payment was nulled", null=True, blank=True)
    voided_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="payments_voided",
    )
    void_reason = models.CharField("why the payment was nulled", max_length=200, blank=True)
    # The staff member whose code approved taking the money — the receptionist
    # the payment files under inside their till session's window.
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="payments_taken",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]
        indexes = [
            # Till reports sum a method's payments inside each session's window.
            models.Index(fields=["booking", "method", "created_at"], name="payment_booking_method_time"),
            # The till's per-session subqueries correlate on method + the
            # session's time window — without this they scan the whole table
            # (joined through booking for the branch) once per session.
            models.Index(fields=["method", "created_at"], name="payment_method_created"),
        ]

    def __str__(self):
        payer = self.companion.name if self.companion_id else self.booking.guest_name
        return f"{payer} · {self.amount} ({self.get_method_display()})"

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        if self.receipt_number is None:
            # Numbers come from the row id, so they only exist after the first save.
            self.receipt_number = f"RCP-{self.pk:04d}"
            super().save(update_fields=["receipt_number"])


class BookingPaymentCorrection(models.Model):
    """Every edit of a payment row — the field changes made, the reason they
    were made, and who made them. A payment is a money record, so its ledger
    row never changes silently."""

    payment = models.ForeignKey(BookingPayment, on_delete=models.CASCADE, related_name="corrections")
    # {field: [old, new]} — old and new as display strings (null allowed).
    changes = models.JSONField("the fields changed as name → [old, new]", default=dict)
    reason = models.CharField("why the payment was corrected", max_length=200)
    corrected_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.payment.receipt_number or self.payment_id} corrected ({self.reason})"


class Referral(models.Model):
    """A new client brought in by someone — usually a returning guest. The referrer
    earns a gift voucher, whose commission matures day by day: every billed
    day whose rate the referred client's room payments cover in full earns
    its share of the voucher — advances and deposit included, so a stay paid
    ahead matures every covered day at once, and a balance settled after
    checkout releases the days it covers too. The bill is cross-checked
    whenever money lands; a stay not yet in house earns nothing, and a
    cancelled booking voids the referral."""

    class Maturity(models.TextChoices):
        PARTIAL = "partial", "Partial — awaiting full payment"
        MATURED = "matured", "Matured — client paid in full"
        VOID = "void", "Void — booking cancelled"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="referrals")
    booking = models.OneToOneField(
        Booking, on_delete=models.CASCADE, related_name="referral",
        help_text="The referred client's booking.",
    )
    referrer_name = models.CharField("who referred this client", max_length=120, blank=True)
    referrer_phone = models.CharField(max_length=20, blank=True)
    # An agreed per-day commission settled at the desk — blank pays the room's
    # own per-day commission instead.
    commission = models.DecimalField(
        "agreed commission per day", max_digits=10, decimal_places=2, null=True, blank=True,
    )
    # The channel the referrer's commission pays out through — picked at
    # check-in, cash by default. Every money channel but the pay-later marker.
    payout_method = models.CharField(
        "commission payout channel", max_length=10, default="cash",
        choices=[m for m in BookingPayment.Method.choices if m[0] not in (BookingPayment.Method.LATER, BookingPayment.Method.BALANCE)],
    )
    # New payments on the client's booking settle the matured commission still
    # owed — a payout expenses the open till through `payout_method`.
    auto_payout = models.BooleanField("pay out commission as the client pays", default=False)
    # A free-text desk note on the referral — e.g. how the payout was agreed.
    note = models.CharField(max_length=200, blank=True)
    voucher_code = models.CharField("gift voucher code", max_length=12, unique=True, null=True, editable=False)
    redeemed_at = models.DateTimeField(null=True, blank=True)
    redeemed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="vouchers_redeemed",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.referrer_name} → {self.booking.guest_name}"

    @property
    def room_bill(self):
        """The rooms share of the stay's bill — packages sell on top of it, but
        a package sale isn't a room payment: the commission neither earns on
        package money nor waits on it."""
        return self.booking.bill_total - sum(
            (p.amount for p in self.booking.extra_packages.all()), Decimal(0))

    @property
    def paid_amount(self):
        """Deposit + every room payment the client made — the commission
        cross-checks all the room's money whenever it lands: advances and
        prepayments count, package sales never do, and a balance settled
        after the guest left counts too. A referenced bill's VAT share
        counts as room-settled."""
        booking = self.booking
        money = (booking.deposit or Decimal(0)) + sum(
            p.amount for p in booking.payments.all()
            if p.voided_at is None and p.package_id is None
        )
        bill = self.room_bill
        return money + min(booking.tax_vat, max(bill - money, Decimal(0)))

    @property
    def daily_commission(self):
        """What one billed day paid in full earns the referrer — the agreed
        per-day amount when one's set, else the room's per-day commission."""
        if self.commission is not None:
            return self.commission
        room = self.booking.room
        if not room or not room.commission:
            return Decimal(0)
        return room.commission

    @property
    def full_commission(self):
        """The voucher's full value once the stay is paid in full — the
        per-day commission for every billed day."""
        return self.daily_commission * self.booking.billed_nights

    @property
    def days_matured(self):
        """Billed days whose rate the client's room money has covered in
        full — the room bill slices into one charge per billed day, and
        every day the payments cover earns its share of the voucher. Money
        paid ahead counts the same, so an advance covering every day's rate
        matures the whole voucher the moment it lands; a day only part-paid
        earns nothing yet. A stay not yet in house earns nothing, and a
        cancelled one voids outright."""
        booking = self.booking
        if booking.status in (Booking.Status.RESERVED, Booking.Status.CANCELLED):
            return 0
        bill = self.room_bill
        nights = booking.billed_nights
        if bill <= 0 or not nights:
            return 0
        return min(nights, int(self.paid_amount * nights // bill))

    @property
    def matured_commission(self):
        """Commission earned so far — the per-day commission for every billed
        day paid in full: the agreed daily rate, or the room's own, for each
        covered day. The count never exceeds the stay's billed days, so the
        voucher matures in full once the room bill is covered — and no
        further."""
        days = self.days_matured
        if not days:
            return Decimal(0)
        return self.daily_commission * days

    @property
    def paid_out(self):
        """Commission already paid to the referrer through the Commissions page —
        the paid expense payouts recorded against this referral."""
        return sum(
            (p.amount for p in self.payouts.all() if p.payment_status == Expense.PaymentStatus.PAID),
            Decimal(0),
        )

    @property
    def outstanding_commission(self):
        """Matured commission still owed to the referrer — the payable amount."""
        return max(self.matured_commission - self.paid_out, Decimal(0))

    @property
    def maturity(self):
        if self.booking.status == Booking.Status.CANCELLED:
            return self.Maturity.VOID
        fully = self.paid_amount > 0 and self.matured_commission >= self.full_commission
        return self.Maturity.MATURED if fully else self.Maturity.PARTIAL

    def record_payout(self, amount, session, method=None, created_by=None):
        """A commission payout to the referrer — logged as a commission expense
        on the branch's open till, leaving through `method` (the referral's own
        payout channel when none is named)."""
        expense = Expense.objects.create(
            branch=self.branch,
            session=session,
            referral=self,
            category=Expense.Category.COMMISSION,
            name=f"Referral commission {self.voucher_code} — {self.booking.guest_name}",
            amount=amount,
            method=method or self.payout_method or Expense.Method.CASH,
            supplier_name=self.referrer_name,
            supplier_phone=self.referrer_phone,
            created_by=created_by,
        )
        Supplier.register(self.branch, expense.supplier_name, expense.supplier_phone)
        return expense

    def clawback_overpaid(self):
        """Money that un-matured — a nulled or corrected payment, a reprice
        that pushes the bill past what's settled — leaves the referrer
        overpaid: the newest paid payouts shrink to what the covered days
        still earn and a fully clawed one drops off. Returns (what had been
        paid out, what clawed back)."""
        # A caller mid-flow can hold a stale prefetch — recompute on a fresh read.
        self.booking = Booking.objects.get(pk=self.booking_id)
        payouts = list(
            Expense.objects.select_for_update().filter(
                referral=self, payment_status=Expense.PaymentStatus.PAID,
            ).order_by("-created_at", "-pk")
        )
        paid_out = sum((p.amount for p in payouts), Decimal(0))
        overpaid = paid_out - self.matured_commission
        reverted = Decimal(0)
        for payout in payouts:
            if overpaid <= 0:
                break
            claw = min(payout.amount, overpaid)
            payout.amount -= claw
            overpaid -= claw
            reverted += claw
            if payout.amount <= 0:
                payout.delete()
            else:
                payout.save(update_fields=["amount", "updated_at"])
        return paid_out, reverted

    def auto_settle(self, created_by=None):
        """Pay out the voucher days the client's payments now cover — runs
        after money lands on the booking, so a voucher settles itself the
        moment a payment covers another day's rate in full, an advance
        paying every day settling it all at once, even a balance settled
        after checkout. Nothing settles before check-in or on a cancelled
        stay. Skips silently when the referral isn't auto-pay, nothing new
        has matured, or the till is closed (the voucher stays payable on
        the Commissions page)."""
        if not self.auto_payout or self.booking.status in (Booking.Status.RESERVED, Booking.Status.CANCELLED):
            return None
        # Maturity reads the booking's payments — a caller mid-flow can hold a
        # stale prefetch, so recompute on a fresh read for the just-landed
        # payment to count.
        self.booking = Booking.objects.get(pk=self.booking_id)
        outstanding = self.outstanding_commission
        if outstanding <= 0:
            return None
        session = TillSession.objects.filter(branch=self.branch, closed_at__isnull=True).first()
        if session is None:
            return None
        return self.record_payout(outstanding, session, created_by=created_by)

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        if self.voucher_code is None:
            # Codes come from the row id, so they only exist after the first save.
            self.voucher_code = f"GV-{self.pk:04d}"
            super().save(update_fields=["voucher_code"])


class Voucher(models.Model):
    """Client credit the house holds — money a guest left behind that they can
    redeem on a future stay. An `advance` voucher is the checkout's held
    advance (paid ahead for nights not slept, kept by the house); a `credit`
    voucher comes from a cancellation or a room-change downgrade balance.
    Vouchers never expire and are keyed like the clients rollup, so the
    credit follows the guest to their next check-in."""

    class Kind(models.TextChoices):
        # Paid ahead for nights not slept — the house holds it as the
        # client's advance payment, redeemable on their next stay.
        ADVANCE = "advance", "Advance payment"
        # Cancellation or room-change balance taken as credit.
        CREDIT = "credit", "Credit voucher"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="vouchers")
    # The booking that issued this voucher.
    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="vouchers")
    code = models.CharField("voucher code", max_length=12, unique=True, null=True, editable=False)
    kind = models.CharField(max_length=10, choices=Kind.choices, default=Kind.CREDIT)
    # The clients rollup key (id:…/ph:…/em:…/nm:…) — how the next check-in
    # finds this client's outstanding credit.
    key = models.CharField("client rollup key", max_length=140, blank=True, db_index=True)
    amount = models.DecimalField(max_digits=10, decimal_places=2)
    guest_name = models.CharField(max_length=120)
    guest_phone = models.CharField(max_length=20, blank=True)
    redeemed_at = models.DateTimeField(null=True, blank=True)
    redeemed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="vouchers_collected",
    )
    # The stay the credit was spent on — null while it's still held.
    redeemed_booking = models.ForeignKey(
        Booking, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="credit_vouchers_applied",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.code or 'Voucher'} · {self.guest_name} · {self.amount}"

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        if self.code is None:
            # Codes come from the row id, so they only exist after the first save.
            self.code = f"VC-{self.pk:04d}"
            super().save(update_fields=["code"])


class ClientSuspension(models.Model):
    """A client barred from new bookings — keyed by the same rollup key the
    clients directory assigns (id:…/ph:…/em:…/nm:…), so the hold follows the
    guest whoever books for them. Profile details stay on the bookings
    themselves; only the suspension lives here."""

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="client_suspensions")
    key = models.CharField("client rollup key", max_length=140)
    reason = models.CharField(max_length=160, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="client_suspensions",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["branch", "key"], name="client_suspension_branch_key"),
        ]

    def __str__(self):
        return f"{self.key} · {self.branch.name}"


class ClientClearRequest(models.Model):
    """A desk request to reset a client — the branch manager's approval erases
    every booking and transaction under their rollup key at the branch; the
    admin's approval can wipe the checked branches at once. The guest's
    details live on here as a snapshot, so a cleared client still lists in
    the directory with an empty history instead of vanishing."""

    class Status(models.TextChoices):
        PENDING = "pending", "Pending approval"
        APPROVED = "approved", "Approved"
        DECLINED = "declined", "Declined"
        CANCELLED = "cancelled", "Cancelled"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="client_clear_requests")
    key = models.CharField("client rollup key", max_length=180, db_index=True)
    # The details the client keeps — snapshotted at request time; the wipe
    # removes the bookings these fields came from.
    guest_name = models.CharField(max_length=120)
    guest_phone = models.CharField(max_length=20, blank=True)
    guest_email = models.EmailField(blank=True)
    guest_id_type = models.CharField("ID document type", max_length=20, choices=Booking.IdType.choices, blank=True)
    guest_id_number = models.CharField("ID / passport number", max_length=40, blank=True)
    guest_nationality = models.CharField(max_length=60, blank=True)
    guest_notes = models.TextField(blank=True)
    reason = models.TextField("why the desk wants the history cleared")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING)
    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="client_clear_requests",
    )
    decided_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="client_clear_decisions",
    )
    decided_at = models.DateTimeField(null=True, blank=True)
    cleared_at = models.DateTimeField("when the wipe actually ran", null=True, blank=True)
    # Names of the branches the wipe erased bookings at — the admin can check
    # several houses; a manager's approval only ever holds the request's own.
    cleared_branches = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["branch", "key"], condition=models.Q(status="pending"),
                name="one_pending_client_clear",
            ),
        ]

    def __str__(self):
        return f"{self.guest_name} · {self.branch.name} ({self.get_status_display()})"


class CreditTransfer(models.Model):
    """A checkout's held advance offered to another client — the giver's stay
    stays in house while the offer waits: accepting finishes their checkout
    and keys the advance voucher on the receiver's rollup; declining (or the
    desk withdrawing it) leaves everyone alone — the giver keeps their money
    and their stay."""

    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        ACCEPTED = "accepted", "Accepted"
        DECLINED = "declined", "Declined"
        CANCELLED = "cancelled", "Cancelled"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="credit_transfers")
    # The stay that checks out on acceptance.
    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="credit_transfers")
    from_key = models.CharField("giver's client rollup key", max_length=180, db_index=True)
    from_name = models.CharField(max_length=120)
    to_key = models.CharField("receiver's client rollup key", max_length=180, db_index=True)
    to_name = models.CharField(max_length=120)
    to_phone = models.CharField(max_length=20, blank=True)
    # The advance offered — snapshotted at request; acceptance moves whatever
    # the stay still holds, up to this.
    amount = models.DecimalField(max_digits=10, decimal_places=2)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING)
    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="credit_transfers",
    )
    decided_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="credit_transfer_decisions",
    )
    decided_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["booking"], condition=models.Q(status="pending"),
                name="one_pending_credit_transfer",
            ),
        ]

    def __str__(self):
        return f"{self.from_name} → {self.to_name} · {self.amount} ({self.get_status_display()})"


def package_image_path(instance, filename):
    return f"package_images/{uuid.uuid4().hex}{Path(filename).suffix.lower()}"


class ExtraPackage(models.Model):
    """An add-on a branch sells on top of a stay — a spa session, dinner, airport
    pickup or tour. Registered by the branch manager; suspended packages stay on
    record but can't be offered to guests."""

    class Category(models.TextChoices):
        FOOD = "food", "Food"
        TRAVEL = "travel", "Travel"
        TOURIST = "tourist", "Tourist"
        SAFE_STORAGE = "safe_storage", "Safe storage"
        OTHER = "other", "Other"

    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        SUSPENDED = "suspended", "Suspended"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="extra_packages")
    category = models.CharField(max_length=20, choices=Category.choices, default=Category.OTHER)
    name = models.CharField("package name", max_length=120)
    description = models.TextField(blank=True)
    amount = models.DecimalField("package price", max_digits=10, decimal_places=2)
    image = models.ImageField(upload_to=package_image_path, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.ACTIVE)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]
        indexes = [
            models.Index(fields=["branch", "status"], name="pkg_branch_status"),
        ]

    def __str__(self):
        return f"{self.name} · {self.branch.name}"


@receiver(post_delete, sender=ExtraPackage)
def _delete_package_image_file(sender, instance, **kwargs):
    if instance.image:
        instance.image.delete(save=False)


class Supplier(models.Model):
    """A party the branch pays — stock suppliers and expense payees. Registered
    automatically the first time an expense or purchase names them, so the
    front desk can autocomplete name and phone next time."""

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="suppliers")
    name = models.CharField(max_length=120)
    phone = models.CharField(max_length=30, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(fields=["branch", "name"], name="supplier_branch_name"),
        ]

    def __str__(self):
        return f"{self.name} · {self.branch.name}"

    @classmethod
    def register(cls, branch, name, phone=""):
        """Remember a supplier for autocomplete — a new name is added, and the
        phone is updated whenever a record gives a different one."""
        name, phone = name.strip(), phone.strip()
        if not name:
            return None
        supplier = cls.objects.filter(branch=branch, name__iexact=name).first()
        if supplier is None:
            return cls.objects.create(branch=branch, name=name, phone=phone)
        if phone and phone != supplier.phone:
            supplier.phone = phone
            supplier.save(update_fields=["phone"])
        return supplier


class Expense(models.Model):
    """Money the branch spent — logged by the front desk from Accounts → Expense.
    `supplier_name` is the person or company the money went to."""

    class Category(models.TextChoices):
        SUPPLIES = "supplies", "Supplies"
        UTILITIES = "utilities", "Utilities"
        MAINTENANCE = "maintenance", "Maintenance"
        SALARIES = "salaries", "Salaries & wages"
        TRANSPORT = "transport", "Transport"
        MARKETING = "marketing", "Marketing"
        FOOD_BEVERAGE = "food_beverage", "Food & beverage"
        COMMISSION = "commission", "Referral commission"
        ACTIVITY = "activity", "Room activity"
        OTHER = "other", "Other"

    class PaymentStatus(models.TextChoices):
        PENDING = "pending", "Pending"
        PAID = "paid", "Paid"

    class Method(models.TextChoices):
        MPESA = "mpesa", "M-Pesa"
        CASH = "cash", "Cash"
        VISA = "visa", "Visa"
        BANK = "bank", "Bank transfer"
        OTHER = "other", "Other"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="expenses")
    # The till session the expense was registered under — set on creation;
    # null only for records logged before tills tracked spending.
    session = models.ForeignKey(
        "TillSession", on_delete=models.SET_NULL, null=True, blank=True, related_name="expenses"
    )
    # The referral a commission payout settles — null on every ordinary expense.
    referral = models.ForeignKey(
        Referral, on_delete=models.SET_NULL, null=True, blank=True, related_name="payouts"
    )
    # The room activity a 'Room activity' expense was generated from — null on
    # ordinary expenses; deleting the activity takes its expense with it.
    activity = models.ForeignKey(
        RoomActivity, on_delete=models.CASCADE, null=True, blank=True, related_name="expenses"
    )
    category = models.CharField(max_length=20, choices=Category.choices, default=Category.OTHER)
    name = models.CharField("expense name", max_length=160)
    amount = models.DecimalField(max_digits=10, decimal_places=2)
    # The channel the money left through — recorded on commission payouts;
    # ordinary expenses don't pick a method (they're drawn from the cash drawer).
    method = models.CharField(max_length=10, choices=Method.choices, null=True, blank=True)
    supplier_name = models.CharField("supplier / paid to", max_length=120, blank=True)
    supplier_phone = models.CharField("supplier phone", max_length=30, blank=True)
    payment_status = models.CharField(
        "payment status", max_length=10, choices=PaymentStatus.choices, default=PaymentStatus.PAID
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="expenses_recorded",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["branch", "-created_at"], name="expense_branch_created"),
        ]

    def __str__(self):
        return f"{self.name} · {self.amount} ({self.get_payment_status_display()})"


class StockPurchase(models.Model):
    """Stock bought for the branch from an outside supplier — logged from
    Accounts → Buy stock. `unit_price` is the buying price of each item."""

    class PaymentStatus(models.TextChoices):
        PENDING = "pending", "Pending"
        PAID = "paid", "Paid"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="stock_purchases")
    # The till session the purchase was registered under — see Expense.session.
    session = models.ForeignKey(
        "TillSession", on_delete=models.SET_NULL, null=True, blank=True, related_name="stock_purchases"
    )
    supplier_name = models.CharField("supplier name", max_length=120)
    supplier_phone = models.CharField("supplier phone", max_length=20, blank=True)
    item = models.CharField("supplied item", max_length=160)
    quantity = models.PositiveIntegerField(default=1)
    unit_price = models.DecimalField("buying price each", max_digits=10, decimal_places=2)
    payment_status = models.CharField(
        "payment status", max_length=10, choices=PaymentStatus.choices, default=PaymentStatus.PAID
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="stock_purchases_recorded",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["branch", "-created_at"], name="stockpurchase_branch_created"),
        ]

    def __str__(self):
        return f"{self.item} × {self.quantity} · {self.supplier_name}"


class TillSession(models.Model):
    """The branch's day session — the counter till opened for one business
    day. Every receptionist works inside it; each booking, payment and spend
    files under the member who did it (their `created_by`), so the session is
    shared while the work stays attributed. A branch can only have one open
    session at a time (enforced in the viewset, which can see the caller's
    branch), and the day can only be ended once the branch's configured
    closing time is reached."""

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="till_sessions")
    opening_float = models.DecimalField("opening cash float", max_digits=10, decimal_places=2)
    opening_mpesa = models.DecimalField("opening M-Pesa", max_digits=10, decimal_places=2, default=0)
    opening_card = models.DecimalField("opening credit card", max_digits=10, decimal_places=2, default=0)
    note = models.CharField("opening note", max_length=200, blank=True)
    opened_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="till_sessions_opened",
    )
    opened_at = models.DateTimeField(auto_now_add=True)
    closing_count = models.DecimalField("cash counted at close", max_digits=10, decimal_places=2, null=True, blank=True)
    closing_mpesa = models.DecimalField("M-Pesa counted at close", max_digits=10, decimal_places=2, null=True, blank=True)
    closing_card = models.DecimalField("card counted at close", max_digits=10, decimal_places=2, null=True, blank=True)
    closing_note = models.CharField("closing note", max_length=200, blank=True)
    closed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="till_sessions_closed",
    )
    closed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-opened_at"]
        indexes = [
            # The counter page asks for the branch's open till on every load.
            models.Index(fields=["branch", "closed_at", "-opened_at"], name="till_branch_open"),
        ]

    def __str__(self):
        state = "closed" if self.closed_at else "open"
        return f"Till · {self.branch.name} · {self.opened_at:%d %b %H:%M} ({state})"

    def stamp_inside(self, when=None):
        """The record stamp that files a payment inside this session's window —
        the time itself when it already falls inside, else the window's nearest
        edge. The till report buckets payments by `created_at`, so this stamp is
        what decides which session a payment lands in."""
        end = self.closed_at or timezone.now()
        when = when or timezone.now()
        return min(max(when, self.opened_at), end - timedelta(microseconds=1))

    @staticmethod
    def covering(branch, when):
        """The branch's session whose window held `when` — the till that
        physically held money paid then: the window is [opened_at, closed_at),
        an open session's end still running. Sessions never overlap, so one at
        most matches; None when the time sits between sessions (or `when` is
        unset)."""
        if when is None:
            return None
        return TillSession.objects.filter(
            branch=branch, opened_at__lte=when,
        ).filter(
            models.Q(closed_at__gt=when) | models.Q(closed_at__isnull=True)
        ).first()

    def covers(self, stamp, now=None):
        """Whether `stamp` sits inside this session's window — the check
        `covering` answers the other way, for a stamp already on record."""
        return self.opened_at <= stamp < (self.closed_at or now or timezone.now())

    @classmethod
    def filing_for(cls, branch, when):
        """The session a `when` files into — the one covering it, else a
        re-created session around it: a paid time the till never ran over
        (the day was never opened, or fell in a gap between sessions) still
        gets its own window, so backdated money counts on the day it was
        collected instead of dropping into the till open now. None for an
        unset or future `when` — that's no time to recreate a day."""
        session = cls.covering(branch, when)
        if session is not None or when is None or when > timezone.now():
            return session
        # Serialize on the branch — a second write backdated to the same
        # uncovered day must wait for, then ride, the first's session.
        if transaction.get_connection().in_atomic_block:
            Branch.objects.select_for_update().get(pk=branch.pk)
            session = cls.covering(branch, when)
            if session is not None:
                return session
        # Bound the new window by the day's own edges and the neighbouring
        # sessions — it holds `when` and never overlaps a real session.
        day_start = datetime.combine(
            timezone.localdate(when), time.min, tzinfo=timezone.get_current_timezone()
        )
        day_end = day_start + timedelta(days=1)
        bounds = cls.objects.filter(branch=branch).aggregate(
            prev=models.Max("closed_at", filter=models.Q(closed_at__lte=when)),
            nxt=models.Min("opened_at", filter=models.Q(opened_at__gt=when)),
        )
        start = max(day_start, bounds["prev"] or day_start)
        end = min(day_end, bounds["nxt"] or day_end)
        session = cls.objects.create(
            branch=branch, opening_float=0,
            # Still running only while its end hasn't passed yet — a day the
            # desk is still inside becomes its open session.
            closed_at=end if end <= timezone.now() else None,
            note="Re-created session — no till ran over this period.",
        )
        # opened_at is auto_now_add — the window's real start goes on after.
        cls.objects.filter(pk=session.pk).update(opened_at=start)
        session.refresh_from_db()
        return session

    def has_activity(self):
        """Any business inside the session's window — a room booking taken, a
        payment recorded (voided ones too: the record still exists), a drawing
        or spend filed under it, or a kiosk sale rung up. Only a session that
        saw none of this may be deleted."""
        end = self.closed_at or timezone.now()
        window = {"created_at__gte": self.opened_at, "created_at__lt": end}
        return (
            Booking.objects.filter(branch_id=self.branch_id, **window).exists()
            or BookingPayment.objects.filter(booking__branch_id=self.branch_id, **window).exists()
            or KioskReceipt.objects.filter(branch_id=self.branch_id, **window).exists()
            or self.drawings.exists()
            or self.expenses.exists()
            or self.stock_purchases.exists()
        )


class TillDrawing(models.Model):
    """Money taken out of the till mid-session — change float, a payout,
    banking. `method` is the channel it left through: physical cash, the
    M-Pesa line or the card account. Belongs to a session so every drawing
    lands inside a till report."""

    class Method(models.TextChoices):
        CASH = "cash", "Cash"
        MPESA = "mpesa", "M-Pesa"
        VISA = "visa", "Visa card"

    session = models.ForeignKey(TillSession, on_delete=models.CASCADE, related_name="drawings")
    method = models.CharField(max_length=10, choices=Method.choices, default=Method.CASH)
    amount = models.DecimalField(max_digits=10, decimal_places=2)
    reason = models.CharField(max_length=200, blank=True)
    given_to = models.CharField("drawn by / given to", max_length=120, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="till_drawings",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]

    def __str__(self):
        return f"{self.amount} · {self.reason or 'drawing'} ({self.session})"


def kiosk_item_image_path(instance, filename):
    return f"kiosk_items/{uuid.uuid4().hex}{Path(filename).suffix.lower()}"


class KioskItem(models.Model):
    """An item the branch sells at its kiosk — drinks, snacks, toiletries and
    other counter goods. `quantity` is the live stock level; every change is
    written by a KioskMovement so the level always has a ledger behind it."""

    class Category(models.TextChoices):
        DRINKS = "drinks", "Drinks"
        SNACKS = "snacks", "Snacks"
        FOOD = "food", "Food"
        TOILETRIES = "toiletries", "Toiletries"
        OTHER = "other", "Other"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="kiosk_items")
    category = models.CharField(max_length=20, choices=Category.choices, default=Category.OTHER)
    name = models.CharField("item name", max_length=120)
    price = models.DecimalField("selling price", max_digits=10, decimal_places=2)
    image = models.ImageField(upload_to=kiosk_item_image_path, blank=True)
    quantity = models.PositiveIntegerField("stock on hand", default=0)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="kiosk_items_registered",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(fields=["branch", "name"], name="kiosk_item_branch_name"),
        ]
        indexes = [
            models.Index(fields=["branch", "name"], name="kioskitem_branch_name"),
        ]

    def __str__(self):
        return f"{self.name} · {self.branch.name}"


@receiver(post_delete, sender=KioskItem)
def _delete_kiosk_item_image(sender, instance, **kwargs):
    if instance.image:
        instance.image.delete(save=False)


class KioskReceipt(models.Model):
    """One kiosk sale — the receipt it issues. Its item lines are the
    KioskMovement rows (reason=sale) pointing back here, so stock and receipts
    can never disagree."""

    class Method(models.TextChoices):
        MPESA = "mpesa", "M-Pesa"
        CASH = "cash", "Cash"
        VISA = "visa", "Visa"
        OTHER = "other", "Other"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="kiosk_receipts")
    number = models.CharField("receipt number", max_length=12, unique=True, null=True, editable=False)
    method = models.CharField(max_length=10, choices=Method.choices, default=Method.CASH)
    total = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    note = models.CharField(max_length=200, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="kiosk_sales_recorded",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["branch", "-created_at"], name="kioskreceipt_branch_created"),
        ]

    def __str__(self):
        return f"{self.number or 'KRC-????'} · {self.total}"

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        if self.number is None:
            # Numbers come from the row id, so they only exist after the first save.
            self.number = f"KRC-{self.pk:04d}"
            super().save(update_fields=["number"])


class KioskPurchase(models.Model):
    """Stock bought for the kiosk — one supplier delivery that can carry
    several items. Its KioskMovement rows (kind=in, reason=restock) point
    back here, so stock levels and the purchase record can never disagree."""

    class PaymentStatus(models.TextChoices):
        PAID = "paid", "Paid in full"
        PARTIAL = "partial", "Part paid"
        UNPAID = "unpaid", "Not paid"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="kiosk_purchases")
    number = models.CharField("purchase number", max_length=12, unique=True, null=True, editable=False)
    supplier_name = models.CharField("supplier name", max_length=120)
    supplier_phone = models.CharField("supplier phone", max_length=30, blank=True)
    payment_status = models.CharField(
        "payment status", max_length=10, choices=PaymentStatus.choices, default=PaymentStatus.PAID
    )
    amount_paid = models.DecimalField("paid so far", max_digits=10, decimal_places=2, default=0)
    total = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    note = models.CharField(max_length=200, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="kiosk_purchases_recorded",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["branch", "-created_at"], name="kioskpurchase_branch"),
        ]

    def __str__(self):
        return f"{self.number or 'PUR-????'} · {self.supplier_name} · {self.total}"

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        if self.number is None:
            # Numbers come from the row id, so they only exist after the first save.
            self.number = f"PUR-{self.pk:04d}"
            super().save(update_fields=["number"])


class KioskMovement(models.Model):
    """One stock change on a kiosk item — restocked in, or out through a sale,
    damage or correction. `balance_after` snapshots the item's level right after
    the move so the movement report reads like a ledger."""

    class Kind(models.TextChoices):
        IN = "in", "Stock in"
        OUT = "out", "Stock out"

    class Reason(models.TextChoices):
        RESTOCK = "restock", "Restock"
        RETURN = "return", "Return"
        SALE = "sale", "Sale"
        DAMAGE = "damage", "Damage / loss"
        CORRECTION = "correction", "Correction"
        OTHER = "other", "Other"

    item = models.ForeignKey(KioskItem, on_delete=models.CASCADE, related_name="movements")
    kind = models.CharField(max_length=4, choices=Kind.choices)
    reason = models.CharField(max_length=12, choices=Reason.choices)
    quantity = models.PositiveIntegerField()
    # Lines snapshot their unit price — the selling price on sales, the buying
    # price on restock deliveries — so later price edits don't rewrite history.
    unit_price = models.DecimalField("price each when recorded", max_digits=10, decimal_places=2, null=True, blank=True)
    amount = models.DecimalField("line total when recorded", max_digits=10, decimal_places=2, null=True, blank=True)
    receipt = models.ForeignKey(
        KioskReceipt, on_delete=models.SET_NULL, null=True, blank=True, related_name="lines"
    )
    purchase = models.ForeignKey(
        KioskPurchase, on_delete=models.SET_NULL, null=True, blank=True, related_name="lines"
    )
    balance_after = models.PositiveIntegerField("stock level after this move", default=0)
    note = models.CharField(max_length=200, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="kiosk_movements_recorded",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["item", "-created_at"], name="kioskmove_item_created"),
            models.Index(fields=["receipt"], name="kioskmove_receipt"),
            models.Index(fields=["purchase"], name="kioskmove_purchase"),
        ]

    def __str__(self):
        sign = "+" if self.kind == self.Kind.IN else "-"
        return f"{self.item.name} {sign}{self.quantity} ({self.get_reason_display()})"


class KraCode(models.Model):
    """A KRA transaction code recorded against a ledger row — keyed by
    (kind, record_id) so one table covers every transaction the accounts
    pages merge: payments, deposits, expenses, stock buys and till drawings.
    Not a FK on purpose: a code stays on file even when its record is
    corrected or voided, mirroring the audit trail."""

    class Kind(models.TextChoices):
        PAYMENT = "payment", "Booking payment"
        DEPOSIT = "deposit", "Booking deposit"
        EXPENSE = "expense", "Expense"
        STOCK = "stock", "Stock purchase"
        DRAWING = "drawing", "Till drawing"

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name="kra_codes")
    kind = models.CharField(max_length=16, choices=Kind.choices)
    record_id = models.PositiveIntegerField("the transaction's id in its own table")
    code = models.CharField("KRA transaction code", max_length=64)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="kra_codes_recorded",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="kra_codes_updated",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-updated_at"]
        indexes = [
            # Branch-scoped lists order by -updated_at.
            models.Index(fields=["branch", "-updated_at"], name="kracode_branch_updated"),
        ]
        constraints = [
            models.UniqueConstraint(fields=["kind", "record_id"], name="kracode_kind_record"),
        ]

    def __str__(self):
        return f"{self.get_kind_display()} #{self.record_id} · {self.code}"
