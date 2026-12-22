import json
import re
import secrets
from decimal import Decimal

from django.contrib.auth import password_validation
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone
from rest_framework import serializers

from accounts.models import User, six_digit_code

from .models import Booking, BookingGuest, BookingPackage, BookingPayment, BookingPaymentCorrection, Branch, BranchSettings, ClientSuspension, Expense, ExtraPackage, KioskItem, KioskMovement, KioskPurchase, KioskReceipt, KraCode, Referral, Room, RoomActivity, RoomPhoto, StockPurchase, Supplier, Ticket, TicketAttachment, TicketItem, TillDrawing, TillSession, Voucher, _client_key_of
from .permissions import BRANCH_ROLES, KIOSK_SELL_ROLES, TICKET_ASSIGN_ROLES

MAX_PHOTO_BYTES = 3 * 1024 * 1024
PIN_RE = re.compile(r"\d{6}")


DEFAULT_DIAL = "254"  # The system runs Kenyan branches — see _phone_tail.


def _phone_tail(value):
    """The last 9 digits of a phone number — identifies a local line across +254/07 formats."""
    return re.sub(r"\D", "", value or "")[-9:]


def _valid_phone(value):
    digits = value.lstrip("+").replace(" ", "").replace("-", "")
    return digits.isdigit() and 9 <= len(digits) <= 15


def _normalize_phone(value):
    """The stored form — +<country code><subscriber>, no spaces or dashes. A number
    typed in local format (795… or 0795…) is assumed Kenyan and gets the +254."""
    v = re.sub(r"[\s-]+", "", (value or "").strip())
    if not v:
        return v
    if v.startswith("+"):
        # A trunk 0 left after the code — "+254 0…" is "+254…".
        trunk = "+" + DEFAULT_DIAL + "0"
        if v.startswith(trunk):
            v = "+" + DEFAULT_DIAL + v[len(trunk):]
        return v
    if v.startswith(DEFAULT_DIAL):
        return "+" + v
    return "+" + DEFAULT_DIAL + v.lstrip("0")


def _clear_prefetch(instance):
    """Drop an instance's cached prefetched relations and memoized totals.
    Nested rows replaced inside create/update leave stale objects in the
    cache, which then leaks into the serialized response."""
    cache = getattr(instance, "_prefetched_objects_cache", None)
    if cache is not None:
        cache.clear()
    for key in getattr(instance, "DERIVED_MEMO", ()):
        instance.__dict__.pop(key, None)


def _room_clash(room, start, end, exclude=None):
    """The live booking (reserved/occupied) overlapping `room` over [start, end), if any."""
    qs = Booking.objects.filter(
        room=room, status__in=Booking.ACTIVE_STATUSES, start__lt=end, end__gt=start,
    )
    if exclude:
        qs = qs.exclude(pk=exclude)
    return qs.select_related("room").first()


def _check_room_clashes(room, start, end, companions, instance=None):
    """Raises a validation error if the main room or a companion's own room is
    already booked for the period. `companions` are dicts holding Room objects."""
    exclude = getattr(instance, "pk", None)
    if room and start and end:
        other = _room_clash(room, start, end, exclude)
        if other:
            raise serializers.ValidationError(
                {"room": f"{room.name} is already {other.status} for that period ({other.guest_name})."}
            )
    for c in companions or []:
        r = c.get("room")
        if not r:
            continue
        c_start, c_end = c.get("start") or start, c.get("end") or end
        if c_start and c_end:
            other = _room_clash(r, c_start, c_end, exclude)
            if other:
                raise serializers.ValidationError(
                    {"companions": f"{r.name} is already {other.status} for that period ({other.guest_name})."}
                )


def _lock_rooms(room_ids):
    """Lock room rows (in a stable order) so concurrent booking writes serialize
    on the rooms instead of racing past each other's overlap checks."""
    if room_ids:
        list(Room.objects.select_for_update().filter(pk__in=room_ids).order_by("pk"))


# ---- read-path dict builders ------------------------------------------------
# DRF's per-field machinery — source traversal plus an `inspect.signature` call
# on every callable attribute — costs ~2 ms per row on the nested booking
# shape, ~1 s of pure CPU inside a 500-row list response that Python threads
# can't parallelise. These builders emit identical output without it; the
# serializer field declarations above stay the contract for writes and docs.


def _iso(dt):
    """DRF's ISO-8601 datetime output — aware values land in local time, UTC reads 'Z'."""
    if dt is None:
        return None
    out = timezone.localtime(dt).isoformat()
    return out[:-6] + "Z" if out.endswith("+00:00") else out


def _dec(value):
    """DRF's DecimalField(decimal_places=2) output — a quantized plain string."""
    return None if value is None else format(Decimal(str(value)).quantize(Decimal("0.01")), "f")


def _withdrawal_as_cash(branch):
    """Whether the branch folds withdrawal collections into its cash totals —
    set under Branch settings → Payments. No settings row means the channel
    stands on its own."""
    settings_obj = getattr(branch, "settings", None)
    return bool(settings_obj and settings_obj.withdrawal_as_cash)


def _guest_dict(g):
    """BookingGuestSerializer's read shape."""
    return {
        "id": g.pk, "name": g.name, "phone": g.phone, "email": g.email,
        "id_type": g.id_type, "id_type_label": g.get_id_type_display(),
        "id_number": g.id_number, "nationality": g.nationality, "notes": g.notes,
        "room": g.room_id, "room_name": g.room.name if g.room_id else None,
        "room_price": _dec(g.room.price) if g.room_id else None,
        "room_day_rest_price": _dec(g.room.day_rest_price) if g.room_id else None,
        "start": _iso(g.start), "end": _iso(g.end), "rate": _dec(g.rate),
    }


def _staff_approver(code, branch, *, roles=None, field="staff_code"):
    """The staff member a keyed-in 6-digit code approves a desk activity as —
    any active staff member allocated to the branch (company roles approve
    anywhere); `roles` narrows who's allowed. The record then files under
    their name instead of whoever holds the sign-in. A shared desk account's
    internal code is nobody's staff code — it can never approve."""
    approver = User.objects.filter(
        code=code, status=User.Status.ACTIVE, is_active=True, reception_of__isnull=True
    ).first()
    if not approver:
        raise serializers.ValidationError({field: "No active staff member has this 6-digit code."})
    if roles is not None and approver.role not in roles:
        raise serializers.ValidationError(
            {field: f"{approver.get_full_name() or 'This staff member'} can't approve this."}
        )
    if approver.role in BRANCH_ROLES and branch and approver.branch_id != branch.id:
        raise serializers.ValidationError(
            {field: f"{approver.get_full_name() or 'This staff member'} isn't allocated to {branch.name}."}
        )
    return approver


def _approve_desk_activity(user, code, branch, *, roles=None, field="staff_code", required=True, everyone=False):
    """Gate a desk write on a staff code — the branch's shared front-desk
    account must key one in so the record files under a named staff member;
    a personal account may send one to file the record under another member
    of staff. `roles` narrows who's allowed to approve — and the front desk
    is the receptionists' own counter, so its shared account only takes a
    receptionist's code unless a call asks for a narrower set.
    `required=False` is for writes that are the day's own rather than a
    member's (the till's opening): no code is demanded, one sent anyway
    still names the member. `everyone` lifts the shared-desk limit — audits
    of the money ledger ask every account for the code so the record always
    names a person. Returns the approver, or None when the caller stands
    alone."""
    code = (code or "").strip()
    if not code:
        if required and (everyone or getattr(user, "reception_of_id", None)):
            raise serializers.ValidationError({field: "Enter your 6-digit staff code to complete this."})
        return None
    if roles is None and getattr(user, "reception_of_id", None):
        roles = {User.Role.BRANCH_RECEPTIONIST}
    return _staff_approver(code, branch, roles=roles, field=field)


def _payment_dict(p):
    """BookingPaymentSerializer's read shape (write-only `guest` omitted)."""
    return {
        "id": p.pk, "companion": p.companion_id,
        "payer": p.companion.name if p.companion_id else p.booking.guest_name,
        "amount": _dec(p.amount), "method": p.method,
        "method_label": p.get_method_display(), "receipt_number": p.receipt_number,
        "reference": p.reference, "note": p.note, "paid_at": _iso(p.paid_at),
        "package": p.package_id, "package_name": p.package.name if p.package_id else None,
        "prepayment": p.prepayment, "extended_nights": p.extended_nights,
        "voided_at": _iso(p.voided_at), "void_reason": p.void_reason,
        "voided_by_name": p.voided_by.get_full_name() if p.voided_by_id else None,
        "created_by": p.created_by_id,
        "created_by_name": p.created_by.get_full_name() if p.created_by_id else None,
        "created_at": _iso(p.created_at),
    }


def _package_dict(p):
    """BookingPackageSerializer's read shape (write-only `guest` omitted)."""
    return {
        "id": p.pk, "package": p.package_id,
        "payer": p.companion.name if p.companion_id else p.booking.guest_name,
        "name": p.name, "amount": _dec(p.amount), "created_at": _iso(p.created_at),
    }


def _correction_dict(c):
    """One payment correction — the audit row reports show beside the money.
    A correction rewrites the payment's record; the money still files under
    `created_at` — the till stamp deciding which session holds it — while
    `paid_at` reads as the corrected "time the money moved" for display.
    The row itself lands on the report covering the edit day. The payment
    fields read as they stand *after* the edit; `changes` holds
    {field: [old, new]} display strings."""
    p = c.payment
    b = p.booking
    return {
        "id": c.pk, "payment": p.pk, "booking": b.pk,
        "ckey": b.client_key, "guest_name": b.guest_name,
        "room": b.room_id, "room_name": b.room.name if b.room_id else None,
        "branch_name": b.branch.name,
        "receipt_number": p.receipt_number,
        "amount": _dec(p.amount), "method": p.method,
        "method_label": p.get_method_display(),
        "paid_at": _iso(p.paid_at), "payment_created": _iso(p.created_at),
        "changes": c.changes, "reason": c.reason,
        "corrected_by": c.corrected_by_id,
        "corrected_by_name": c.corrected_by.get_full_name() if c.corrected_by_id else None,
        "created_at": _iso(c.created_at),
    }


def _kracode_dict(k):
    """KraCode read shape — the transaction pointer (kind + record_id), the
    code itself and who last touched it."""
    return {
        "id": k.pk, "branch": k.branch_id, "kind": k.kind, "kind_label": k.get_kind_display(),
        "record_id": k.record_id, "code": k.code,
        "created_by": k.created_by_id, "created_by_name": k.created_by.get_full_name() if k.created_by_id else None,
        "updated_by": k.updated_by_id, "updated_by_name": k.updated_by.get_full_name() if k.updated_by_id else None,
        "created_at": _iso(k.created_at), "updated_at": _iso(k.updated_at),
    }


def _voucher_dict(v):
    """VoucherSerializer's read shape."""
    return {
        "id": v.pk, "code": v.code, "kind": v.kind, "kind_label": v.get_kind_display(),
        "amount": _dec(v.amount), "redeemed_at": _iso(v.redeemed_at),
        "redeemed_by": v.redeemed_by_id,
        "redeemed_by_name": v.redeemed_by.get_full_name() if v.redeemed_by_id else None,
        "redeemed_booking": v.redeemed_booking_id, "created_at": _iso(v.created_at),
    }


def _referral_dict(r):
    """ReferralSerializer's read shape."""
    b = r.booking
    return {
        "id": r.pk, "booking": r.booking_id,
        "guest_name": b.guest_name, "guest_phone": b.guest_phone,
        "room_name": b.room.name if b.room_id else None,
        "booking_status": b.status, "booking_status_label": b.get_status_display(),
        "booked_by": b.created_by_id,
        "referrer_name": r.referrer_name, "referrer_phone": r.referrer_phone,
        "note": r.note,
        "voucher_code": r.voucher_code,
        "payout_method": r.payout_method, "auto_payout": r.auto_payout,
        "maturity": str(r.maturity), "maturity_label": Referral.Maturity(r.maturity).label,
        "paid": str(r.paid_amount), "billed": str(r.room_bill),
        "commission": str(r.full_commission), "matured": str(r.matured_commission),
        "commission_per_day": str(r.daily_commission),
        "paid_out": str(r.paid_out),
        "payouts": [
            {"id": p.pk, "amount": str(p.amount), "method": p.method,
             "method_label": p.get_method_display() if p.method else None,
             "created_at": _iso(p.created_at)}
            for p in r.payouts.all()
        ],
        "days_total": b.billed_nights, "days_matured": str(r.days_matured),
        "commission_override": _dec(r.commission),
        "redeemed_at": _iso(r.redeemed_at),
        "redeemed_by": r.redeemed_by_id,
        "redeemed_by_name": r.redeemed_by.get_full_name() if r.redeemed_by_id else None,
        "created_at": _iso(r.created_at),
    }


def _drawing_dict(d):
    """TillDrawingSerializer's read shape."""
    return {
        "id": d.pk, "method": d.method, "amount": _dec(d.amount),
        "reason": d.reason, "given_to": d.given_to,
        "created_by": d.created_by_id,
        "created_by_name": d.created_by.get_full_name() if d.created_by_id else None,
        "created_at": _iso(d.created_at),
    }


def _spend_dict(obj):
    """TillSpendSerializer's read shape — `amount` stays a Decimal (JSON number)."""
    is_stock = isinstance(obj, StockPurchase)
    method = getattr(obj, "method", None) or Expense.Method.CASH
    return {
        "id": obj.pk,
        "name": f"{obj.item} × {obj.quantity}" if is_stock else obj.name,
        "amount": obj.unit_price * obj.quantity if is_stock else obj.amount,
        "kind": "Stock purchase" if is_stock else obj.get_category_display(),
        "method": method, "method_label": dict(Expense.Method.choices).get(method),
        "supplier_name": obj.supplier_name,
        "created_by": obj.created_by_id,
        "created_by_name": obj.created_by.get_full_name() if obj.created_by else None,
        "created_at": _iso(obj.created_at),
    }


def _date(d):
    """DRF's ISO-8601 date output."""
    return d.isoformat() if d else None


def _room_photo_dict(p):
    """RoomPhotoSerializer's read shape."""
    return {
        "id": p.pk, "url": p.image.url if p.image else None,
        "thumb": p.thumb.url if p.thumb else (p.image.url if p.image else None),
        "position": p.position,
    }


def _room_dict(obj):
    """RoomSerializer's read shape (write-only photo fields omitted)."""
    photos = list(obj.photos.all())
    first = photos[0] if photos else None
    settings = getattr(obj.branch, "settings", None) if obj.branch_id else None
    return {
        "id": obj.pk, "branch": obj.branch_id,
        "branch_name": obj.branch.name if obj.branch_id else None,
        # The branch's 'listed prices only' billing switch — off, the card
        # price stays out of desk boards and reports; stays bill agreed rates.
        "listed_only": bool(settings and settings.listed_prices_only),
        "name": obj.name, "room_type": obj.room_type,
        "type_label": obj.get_room_type_display(),
        "capacity": obj.capacity, "price": _dec(obj.price),
        "day_rest_price": _dec(obj.day_rest_price), "commission": _dec(obj.commission),
        "description": obj.description, "status": obj.status,
        "status_label": obj.get_status_display(), "status_reason": obj.status_reason,
        "photo": (first.thumb.url if first.thumb else (first.image.url if first.image else None)) if first else None,
        "photos": [_room_photo_dict(p) for p in photos],
        "created_at": _iso(obj.created_at),
    }


def _ticket_dict(obj):
    """TicketSerializer's read shape (write-only file fields omitted)."""
    items = list(obj.items.all())
    return {
        "id": obj.pk, "number": obj.number, "branch": obj.branch_id,
        "branch_name": obj.branch.name if obj.branch_id else None,
        "title": obj.title, "description": obj.description,
        "category": obj.category, "category_label": obj.get_category_display(),
        "priority": obj.priority, "priority_label": obj.get_priority_display(),
        "status": obj.status, "status_label": obj.get_status_display(),
        "room": obj.room_id, "room_name": obj.room.name if obj.room_id else None,
        "location": obj.location, "booking": obj.booking_id,
        "guest_name": obj.booking.guest_name if obj.booking_id else None,
        "reported_by_name": obj.reported_by.get_full_name() if obj.reported_by_id else None,
        "reporter_name": obj.reporter_name,
        "source": obj.source, "source_label": obj.get_source_display(),
        "assigned_to": obj.assigned_to_id,
        "assigned_to_name": obj.assigned_to.get_full_name() if obj.assigned_to_id else None,
        "assignee_name": obj.assignee_name,
        "due": _date(obj.due), "supplier_name": obj.supplier_name,
        "supplier_phone": obj.supplier_phone, "started_on": _date(obj.started_on),
        "hold_reason": obj.hold_reason, "held_on": _date(obj.held_on),
        "labour_cost": _dec(obj.labour_cost), "payment_ref": obj.payment_ref,
        "reopen_reason": obj.reopen_reason, "reopened_on": _date(obj.reopened_on),
        "resolved_at": _iso(obj.resolved_at),
        "items": [{"id": i.pk, "name": i.name, "price": _dec(i.price)} for i in items],
        "items_total": sum((i.price for i in items), Decimal("0")),
        "attachments": [
            {"id": a.pk, "url": a.file.url if a.file else None,
             "name": a.name, "created_at": _iso(a.created_at)}
            for a in obj.attachments.all()
        ],
        "created_at": _iso(obj.created_at),
    }


def _expense_dict(obj):
    """ExpenseSerializer's read shape."""
    referral = getattr(obj, "referral", None)
    booking = referral.booking if referral is not None else None
    return {
        "id": obj.pk, "branch": obj.branch_id,
        "branch_name": obj.branch.name if obj.branch_id else None,
        "session": obj.session_id,
        "category": obj.category, "category_label": obj.get_category_display(),
        "name": obj.name, "amount": _dec(obj.amount),
        "method": obj.method, "method_label": obj.get_method_display(),
        "referral": obj.referral_id,
        # The voucher a commission payout settles — client, house and receipt
        # the reports break out into their own columns.
        "referral_detail": {
            "voucher_code": referral.voucher_code,
            "booking": referral.booking_id,
            "guest_name": booking.guest_name,
            "guest_phone": booking.guest_phone,
            "room": booking.room_id,
            "room_name": booking.room.name if booking.room_id else None,
        } if referral is not None else None,
        "supplier_name": obj.supplier_name, "supplier_phone": obj.supplier_phone,
        "payment_status": obj.payment_status,
        "payment_status_label": obj.get_payment_status_display(),
        "created_by": obj.created_by_id,
        "created_by_name": obj.created_by.get_full_name() if obj.created_by_id else None,
        "created_at": _iso(obj.created_at),
    }


def _stock_purchase_dict(obj):
    """StockPurchaseSerializer's read shape."""
    return {
        "id": obj.pk, "branch": obj.branch_id,
        "branch_name": obj.branch.name if obj.branch_id else None,
        "session": obj.session_id,
        "supplier_name": obj.supplier_name, "supplier_phone": obj.supplier_phone,
        "item": obj.item, "quantity": obj.quantity,
        "unit_price": _dec(obj.unit_price), "total": str(obj.unit_price * obj.quantity),
        "payment_status": obj.payment_status,
        "payment_status_label": obj.get_payment_status_display(),
        "created_by": obj.created_by_id,
        "created_by_name": obj.created_by.get_full_name() if obj.created_by_id else None,
        "created_at": _iso(obj.created_at),
    }


def _booking_dict(obj):
    """BookingSerializer's read shape (write-only referrer fields omitted)."""
    referral = getattr(obj, "referral", None)
    if referral is not None:
        # Pin the back-link so the referral's money properties reuse this
        # prefetched booking instead of fetching a stale, unprefetched copy.
        referral.booking = obj
    bill, paid = obj.bill_total, obj.paid_total
    return {
        "id": obj.pk, "branch": obj.branch_id,
        "branch_name": obj.branch.name if obj.branch_id else None,
        "room": obj.room_id, "room_name": obj.room.name if obj.room_id else None,
        "guest_name": obj.guest_name, "guest_phone": obj.guest_phone,
        "guest_email": obj.guest_email,
        "guest_id_type": obj.guest_id_type,
        "guest_id_type_label": obj.get_guest_id_type_display(),
        "guest_id_number": obj.guest_id_number,
        "guest_nationality": obj.guest_nationality,
        "guests": obj.guests, "guest_notes": obj.guest_notes,
        "companions": [_guest_dict(c) for c in obj.companions.all()],
        "payments": [_payment_dict(p) for p in obj.payments.all()],
        "packages": [_package_dict(p) for p in obj.extra_packages.all()],
        "kind": obj.kind, "kind_label": obj.get_kind_display(),
        "status": obj.status, "status_label": obj.get_status_display(),
        "start": _iso(obj.start), "end": _iso(obj.end), "actual_end": _iso(obj.actual_end),
        "pre_checkout_end": _iso(obj.pre_checkout_end),
        "nights": obj.billed_nights, "deposit": _dec(obj.deposit),
        "tax_reference": obj.tax_reference, "rate": _dec(obj.rate),
        "bill": str(bill), "tax": str(obj.tax_vat), "paid": str(paid),
        "balance": str(bill - paid), "earned": str(obj.earned_total),
        "due": str(obj.due_total), "held": str(obj.held_total),
        "nightly": str(obj.nightly_rate), "listed_only": obj.listed_only,
        "proceed_nights": obj.proceed_nights,
        "referral": _referral_dict(referral) if referral is not None else None,
        "vouchers": [_voucher_dict(v) for v in obj.vouchers.all()],
        "created_by": obj.created_by_id,
        "created_by_name": obj.created_by.get_full_name() if obj.created_by_id else None,
        "created_at": _iso(obj.created_at),
    }


class BranchSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, trim_whitespace=False, required=False)
    confirm_password = serializers.CharField(write_only=True, trim_whitespace=False, required=False)
    status = serializers.ChoiceField(choices=Branch.Status.choices, required=False)
    photo = serializers.ImageField(required=False, allow_null=True)

    class Meta:
        model = Branch
        fields = [
            "id", "name", "phone", "email", "location", "code",
            "password", "confirm_password", "status", "photo", "created_at",
        ]
        read_only_fields = ["id", "created_at"]
        extra_kwargs = {
            "code": {"validators": [six_digit_code]},
        }

    def validate_email(self, value):
        value = value.strip().lower()
        qs = Branch.objects.filter(email__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("A branch with this email already exists.")
        return value

    def validate_code(self, value):
        qs = Branch.objects.filter(code=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("This code is already taken. Please choose another one.")
        return value

    def validate_phone(self, value):
        value = _normalize_phone(value)
        if not _valid_phone(value):
            raise serializers.ValidationError("Enter a valid phone number.")
        return value

    def validate_photo(self, value):
        if value and value.size > MAX_PHOTO_BYTES:
            raise serializers.ValidationError("The picture must be smaller than 3 MB.")
        return value

    def validate(self, attrs):
        password = attrs.get("password")
        if self.instance is None or password:
            if not password:
                raise serializers.ValidationError({"password": "This field is required."})
            if password != attrs.pop("confirm_password", None):
                raise serializers.ValidationError({"confirm_password": "Passwords do not match."})
            if PIN_RE.fullmatch(password):
                if password == attrs.get("code", getattr(self.instance, "code", None)):
                    raise serializers.ValidationError(
                        {"password": "The 6-digit password can't be the same as the sign-in code."}
                    )
                return attrs
            try:
                password_validation.validate_password(password)
            except DjangoValidationError as exc:
                raise serializers.ValidationError({"password": list(exc.messages)})
        else:
            attrs.pop("confirm_password", None)
        return attrs

    def create(self, validated_data):
        password = validated_data.pop("password")
        branch = Branch(**validated_data)
        branch.set_password(password)
        branch.save()
        return branch

    def update(self, instance, validated_data):
        password = validated_data.pop("password", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        if password:
            instance.set_password(password)
        instance.save()
        return instance

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["photo"] = instance.photo.url if instance.photo else None
        return data


BRANCH_SETTINGS_FIELDS = (
    "mpesa_enabled", "mpesa_till", "mpesa_account",
    "cash_enabled", "card_enabled",
    "withdrawal_enabled", "withdrawal_as_cash",
    "bank_enabled", "bank_name", "bank_account_name", "bank_account_number",
    "mpesa_consumer_key", "mpesa_consumer_secret", "mpesa_passkey",
    "card_api_key", "card_api_secret",
    "email_enabled", "sms_enabled", "sms_sender_id",
    "whatsapp_enabled", "whatsapp_number",
    "email_api_key", "sms_api_key", "sms_api_username", "whatsapp_api_key",
    "message_templates",
    "opens_at", "closes_at", "checkin_from", "checkout_by",
    "shift_clock_in", "shift_clock_out", "shift_roles",
    "listed_prices_only",
    "role_themes",
    "sheet_sync_enabled", "sheet_url", "sheet_webapp_url",
)

# Settings fields the profile answers with but never accepts writes for —
# the sheet mirror's generated token and push status.
BRANCH_SETTINGS_READONLY = (
    "sheet_token", "sheet_dirty", "sheet_last_synced_at", "sheet_last_error",
)


class BranchProfileSerializer(serializers.Serializer):
    """The branch's own profile — details, payment methods and guest messaging —
    edited by its manager from Branch settings. Settings fields sit flat beside the
    branch fields; reads fall back to the model defaults when no settings row exists."""

    # Branch details — the subset a manager can change; code and status stay read-only.
    id = serializers.IntegerField(read_only=True)
    name = serializers.CharField(max_length=120)
    phone = serializers.CharField(max_length=20)
    email = serializers.EmailField()
    location = serializers.CharField(max_length=255)
    code = serializers.CharField(read_only=True)
    status = serializers.CharField(read_only=True)
    status_label = serializers.CharField(read_only=True)
    photo = serializers.ImageField(required=False, allow_null=True)

    # Payments
    mpesa_enabled = serializers.BooleanField(required=False)
    mpesa_till = serializers.CharField(max_length=20, required=False, allow_blank=True)
    mpesa_account = serializers.CharField(max_length=40, required=False, allow_blank=True)
    cash_enabled = serializers.BooleanField(required=False)
    card_enabled = serializers.BooleanField(required=False)
    withdrawal_enabled = serializers.BooleanField(required=False)
    withdrawal_as_cash = serializers.BooleanField(required=False)
    bank_enabled = serializers.BooleanField(required=False)
    bank_name = serializers.CharField(max_length=80, required=False, allow_blank=True)
    bank_account_name = serializers.CharField(max_length=120, required=False, allow_blank=True)
    bank_account_number = serializers.CharField(max_length=40, required=False, allow_blank=True)

    # Payment API keys
    mpesa_consumer_key = serializers.CharField(max_length=120, required=False, allow_blank=True)
    mpesa_consumer_secret = serializers.CharField(max_length=120, required=False, allow_blank=True)
    mpesa_passkey = serializers.CharField(max_length=120, required=False, allow_blank=True)
    card_api_key = serializers.CharField(max_length=120, required=False, allow_blank=True)
    card_api_secret = serializers.CharField(max_length=120, required=False, allow_blank=True)

    # Communications
    email_enabled = serializers.BooleanField(required=False)
    sms_enabled = serializers.BooleanField(required=False)
    sms_sender_id = serializers.CharField(max_length=11, required=False, allow_blank=True)
    whatsapp_enabled = serializers.BooleanField(required=False)
    whatsapp_number = serializers.CharField(max_length=20, required=False, allow_blank=True)

    # Communications API keys
    email_api_key = serializers.CharField(max_length=120, required=False, allow_blank=True)
    sms_api_key = serializers.CharField(max_length=120, required=False, allow_blank=True)
    sms_api_username = serializers.CharField(max_length=60, required=False, allow_blank=True)
    whatsapp_api_key = serializers.CharField(max_length=120, required=False, allow_blank=True)

    # Guest message drafts, keyed by trigger
    message_templates = serializers.JSONField(required=False)

    # Branch hours and guest check-in / check-out window
    opens_at = serializers.TimeField(required=False, allow_null=True)
    closes_at = serializers.TimeField(required=False, allow_null=True)
    checkin_from = serializers.TimeField(required=False, allow_null=True)
    checkout_by = serializers.TimeField(required=False, allow_null=True)

    # Staff shift — expected clock-in/out and the branch roles it applies to
    shift_clock_in = serializers.TimeField(required=False, allow_null=True)
    shift_clock_out = serializers.TimeField(required=False, allow_null=True)
    shift_roles = serializers.JSONField(required=False)

    # Billing — on, agreed desk rates are ignored and every night bills the room's card price
    listed_prices_only = serializers.BooleanField(required=False)

    # Appearance — theme name per staff role
    role_themes = serializers.JSONField(required=False)

    # Google Sheets sync — the branch's live spreadsheet mirror
    sheet_sync_enabled = serializers.BooleanField(required=False)
    sheet_url = serializers.CharField(max_length=255, required=False, allow_blank=True)
    sheet_webapp_url = serializers.CharField(max_length=255, required=False, allow_blank=True)

    updated_at = serializers.DateTimeField(read_only=True)

    def validate_message_templates(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("Send an object keyed by message trigger.")
        for trigger, draft in value.items():
            if not isinstance(draft, dict) or not all(
                isinstance(draft.get(k, d), t)
                for k, t, d in (("enabled", bool, True), ("channel", str, ""), ("subject", str, ""), ("body", str, ""))
            ):
                raise serializers.ValidationError(f"The '{trigger}' draft must have enabled/channel/subject/body fields.")
        return value

    def validate_role_themes(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("Send an object of role → theme name.")
        valid = set(User.Role.values)
        for role, theme in value.items():
            if role not in valid:
                raise serializers.ValidationError(f"'{role}' isn't a valid role.")
            if not isinstance(theme, str):
                raise serializers.ValidationError("Theme names must be text.")
        return value

    def validate_shift_roles(self, value):
        if not isinstance(value, list):
            raise serializers.ValidationError("Send a list of branch roles.")
        valid = {
            User.Role.BRANCH_MANAGER,
            User.Role.BRANCH_RECEPTIONIST,
            User.Role.BRANCH_STORE_MANAGER,
            User.Role.BRANCH_EMPLOYEE,
        }
        for role in value:
            if role not in valid:
                raise serializers.ValidationError(f"'{role}' isn't a branch staff role.")
        return list(dict.fromkeys(value))

    def validate(self, attrs):
        settings_obj = getattr(self.instance, "settings", None) if self.instance else None
        clock_in = attrs.get("shift_clock_in", getattr(settings_obj, "shift_clock_in", None))
        clock_out = attrs.get("shift_clock_out", getattr(settings_obj, "shift_clock_out", None))
        if bool(clock_in) != bool(clock_out):
            raise serializers.ValidationError({"shift_clock_out": "Set both the shift clock-in and clock-out times."})
        return attrs

    def validate_name(self, value):
        value = value.strip()
        qs = Branch.objects.filter(name__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("A branch with this name already exists.")
        return value

    def validate_email(self, value):
        value = value.strip().lower()
        qs = Branch.objects.filter(email__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("A branch with this email already exists.")
        return value

    def validate_phone(self, value):
        value = _normalize_phone(value)
        if not _valid_phone(value):
            raise serializers.ValidationError("Enter a valid phone number.")
        return value

    def validate_whatsapp_number(self, value):
        value = _normalize_phone(value)
        if value and not _valid_phone(value):
            raise serializers.ValidationError("Enter a valid WhatsApp number.")
        return value

    def validate_photo(self, value):
        if value and value.size > MAX_PHOTO_BYTES:
            raise serializers.ValidationError("The picture must be smaller than 3 MB.")
        return value

    def validate_sheet_webapp_url(self, value):
        value = value.strip()
        if value and not re.match(r"^https://script\.(google|googleusercontent)\.com/", value):
            raise serializers.ValidationError(
                "Paste the Apps Script web app URL — it starts https://script.google.com/."
            )
        return value

    def validate_sheet_url(self, value):
        return value.strip()

    def update(self, instance, validated_data):
        settings_data = {k: validated_data.pop(k) for k in BRANCH_SETTINGS_FIELDS if k in validated_data}
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if settings_data:
            settings_obj = getattr(instance, "settings", None) or BranchSettings(branch=instance)
            for key, value in settings_data.items():
                setattr(settings_obj, key, value)
            if not settings_obj.sheet_token:
                settings_obj.sheet_token = secrets.token_hex(24)
            settings_obj.save()
        return instance

    def to_representation(self, instance):
        settings_obj = getattr(instance, "settings", None) or BranchSettings(branch=instance)
        if not settings_obj.sheet_token:
            # The Apps Script needs this secret before the first push — hand it
            # out on read so the settings page always has one to show.
            settings_obj.sheet_token = secrets.token_hex(24)
            settings_obj.save()
        data = {
            "id": instance.id,
            "name": instance.name,
            "phone": instance.phone,
            "email": instance.email,
            "location": instance.location,
            "code": instance.code,
            "status": instance.status,
            "status_label": instance.get_status_display(),
            "photo": instance.photo.url if instance.photo else None,
            "updated_at": instance.updated_at,
        }
        for key in BRANCH_SETTINGS_FIELDS:
            data[key] = getattr(settings_obj, key)
        for key in BRANCH_SETTINGS_READONLY:
            data[key] = getattr(settings_obj, key)
        return data


class _UserBranchDefault:
    """Default `branch` for room writes — the caller's own branch (None for company roles)."""

    requires_context = True

    def __call__(self, serializer_field):
        return serializer_field.context["request"].user.branch


class RoomPhotoSerializer(serializers.ModelSerializer):
    url = serializers.SerializerMethodField()
    thumb = serializers.SerializerMethodField()

    class Meta:
        model = RoomPhoto
        fields = ["id", "url", "thumb", "position"]
        read_only_fields = fields

    def get_url(self, obj):
        return obj.image.url if obj.image else None

    def get_thumb(self, obj):
        if obj.thumb:
            return obj.thumb.url
        return obj.image.url if obj.image else None


MAX_ROOM_PHOTOS = 8


class RoomSerializer(serializers.ModelSerializer):
    # Branch roles never send a branch — the default fills in their own and the viewset enforces it.
    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=False, allow_null=True, default=_UserBranchDefault()
    )
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    type_label = serializers.CharField(source="get_room_type_display", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    status = serializers.ChoiceField(choices=Room.Status.choices, required=False)
    photo = serializers.SerializerMethodField()
    photos = RoomPhotoSerializer(many=True, read_only=True)
    # Write-only photo management: `new_photos` are files to add; `remove_photos` is
    # comma-separated ids to delete; `main_photo` is "e:<id>" or "n:<index>" to make first.
    new_photos = serializers.ListField(
        child=serializers.ImageField(), write_only=True, required=False, max_length=MAX_ROOM_PHOTOS
    )
    remove_photos = serializers.CharField(write_only=True, required=False, allow_blank=True)
    main_photo = serializers.CharField(write_only=True, required=False, allow_blank=True)

    class Meta:
        model = Room
        fields = [
            "id", "branch", "branch_name", "name", "room_type", "type_label",
            "capacity", "price", "day_rest_price", "commission", "description", "status", "status_label", "status_reason",
            "photo", "photos", "new_photos", "remove_photos", "main_photo", "created_at",
        ]
        read_only_fields = ["id", "created_at"]
        # The model's UniqueConstraint still guards the DB; validate() reports a
        # friendlier per-field error instead of a generic non-field one.
        validators = []

    def get_photo(self, obj):
        first = obj.photos.first()
        if not first:
            return None
        return first.thumb.url if first.thumb else (first.image.url if first.image else None)

    def to_representation(self, obj):
        # Hand-built read path — identical shape, a fraction of the CPU.
        return _room_dict(obj)

    def to_internal_value(self, data):
        # FormData can't send null — an empty optional rate clears to "no override".
        if hasattr(data, "get") and (data.get("day_rest_price") == "" or data.get("commission") == ""):
            data = data.copy()
            for f in ("day_rest_price", "commission"):
                if data.get(f) == "":
                    data[f] = None
        return super().to_internal_value(data)

    def validate_name(self, value):
        return value.strip()

    def validate_capacity(self, value):
        if not 1 <= value <= 30:
            raise serializers.ValidationError("Capacity must be between 1 and 30 guests.")
        return value

    def validate_price(self, value):
        if value < 0:
            raise serializers.ValidationError("The nightly rate can't be negative.")
        return value

    def validate_day_rest_price(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("The day-rest rate can't be negative.")
        return value

    def validate_commission(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("The commission can't be negative.")
        return value

    def validate_status_reason(self, value):
        return value.strip()

    def _remove_ids(self, raw):
        ids = set()
        for part in (raw or "").split(","):
            part = part.strip()
            if part.isdigit():
                ids.add(int(part))
            elif part:
                raise serializers.ValidationError({"remove_photos": "Send comma-separated photo ids."})
        return ids

    def validate(self, attrs):
        # The branch the room will actually be saved under — the caller's own for branch
        # roles, the chosen/existing one for company roles.
        user_branch = self.context.get("user_branch")
        if self.instance:
            branch = self.instance.branch if user_branch else (attrs.get("branch") or self.instance.branch)
        else:
            branch = user_branch or attrs.get("branch")
        name = attrs.get("name", getattr(self.instance, "name", ""))
        if branch and name:
            qs = Room.objects.filter(branch=branch, name__iexact=name.strip())
            if self.instance:
                qs = qs.exclude(pk=self.instance.pk)
            if qs.exists():
                raise serializers.ValidationError({"name": "A room with this name already exists in this branch."})

        new_files = attrs.get("new_photos") or []
        for f in new_files:
            if f.size > MAX_PHOTO_BYTES:
                raise serializers.ValidationError({"new_photos": "Each picture must be smaller than 3 MB."})
        removes = self._remove_ids(attrs.get("remove_photos", ""))
        if removes:
            owned = set(self.instance.photos.filter(id__in=removes).values_list("id", flat=True)) if self.instance else set()
            if owned != removes:
                raise serializers.ValidationError({"remove_photos": "One of those pictures doesn't belong to this room."})
        keep = (self.instance.photos.count() - len(removes)) if self.instance else 0
        if keep + len(new_files) > MAX_ROOM_PHOTOS:
            raise serializers.ValidationError({"new_photos": f"A room can have at most {MAX_ROOM_PHOTOS} pictures."})
        main = (attrs.get("main_photo") or "").partition(":")
        if main[0] and (main[0] not in ("e", "n") or not main[2].isdigit()):
            raise serializers.ValidationError({"main_photo": "Use 'e:<photo id>' or 'n:<new photo index>'."})
        if main[0] == "e" and self.instance and not self.instance.photos.filter(id=int(main[2])).exists():
            raise serializers.ValidationError({"main_photo": "That picture doesn't belong to this room."})
        if main[0] == "n" and int(main[2]) >= len(new_files):
            raise serializers.ValidationError({"main_photo": "That new picture index is out of range."})
        return attrs

    def create(self, validated_data):
        files = validated_data.pop("new_photos", [])
        room = Room.objects.create(**validated_data)
        for pos, f in enumerate(files):
            RoomPhoto.add(room, f, pos)
        return room

    def update(self, instance, validated_data):
        files = validated_data.pop("new_photos", [])
        removes = self._remove_ids(validated_data.pop("remove_photos", ""))
        main = validated_data.pop("main_photo", "")
        for key, value in validated_data.items():
            setattr(instance, key, value)
        if instance.status == Room.Status.ACTIVE:
            instance.status_reason = ""
        instance.save()

        for p in instance.photos.filter(id__in=removes):
            p.delete()
        added = [RoomPhoto.add(instance, f, 1000 + i) for i, f in enumerate(files)]
        self._resequence(instance, main, added)
        _clear_prefetch(instance)
        return instance

    def _resequence(self, room, main_token, added):
        # Query fresh — `room.photos` may hold a stale prefetch cache after deletions.
        photos = list(RoomPhoto.objects.filter(room=room))
        if main_token:
            kind, _, val = main_token.partition(":")
            target = None
            if kind == "e":
                target = next((p for p in photos if p.id == int(val)), None)
            elif kind == "n" and int(val) < len(added):
                target = added[int(val)]
            if target:
                photos = [target] + [p for p in photos if p.pk != target.pk]
        for i, p in enumerate(photos):
            if p.position != i:
                p.position = i
                p.save(update_fields=["position"])


class RoomActivitySerializer(serializers.ModelSerializer):
    """A logged room activity — the rooms it touched must belong to its branch."""

    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=False, allow_null=True, default=_UserBranchDefault()
    )
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    category_label = serializers.CharField(source="get_category_display", read_only=True)
    payment_status_label = serializers.CharField(source="get_payment_status_display", read_only=True)
    rooms = serializers.PrimaryKeyRelatedField(queryset=Room.objects.all(), many=True)
    room_names = serializers.SerializerMethodField()
    created_by_name = serializers.CharField(source="created_by.get_full_name", read_only=True, default=None)

    class Meta:
        model = RoomActivity
        fields = [
            "id", "branch", "branch_name", "category", "category_label",
            "name", "description", "rooms", "room_names", "amount",
            "payment_status", "payment_status_label", "created_by_name", "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def get_room_names(self, obj):
        return [room.name for room in obj.rooms.all()]

    def validate_name(self, value):
        return value.strip()

    def validate_amount(self, value):
        if value < 0:
            raise serializers.ValidationError("The total price can't be negative.")
        return value

    def validate_rooms(self, value):
        if not value:
            raise serializers.ValidationError("Tick at least one room.")
        return value

    def validate(self, attrs):
        # The branch the activity will actually be saved under — the caller's own
        # for branch roles, the chosen/existing one for company roles.
        user_branch = self.context.get("user_branch")
        if self.instance:
            branch = self.instance.branch if user_branch else (attrs.get("branch") or self.instance.branch)
        else:
            branch = user_branch or attrs.get("branch")
        rooms = attrs.get("rooms")
        if branch and rooms is not None:
            if any(room.branch_id != branch.id for room in rooms):
                raise serializers.ValidationError({"rooms": "Every room must belong to this branch."})
        return attrs


class BookingGuestSerializer(serializers.ModelSerializer):
    id_type = serializers.ChoiceField(choices=Booking.IdType.choices, required=False, allow_blank=True)
    id_type_label = serializers.CharField(source="get_id_type_display", read_only=True, default=None)
    room = serializers.PrimaryKeyRelatedField(queryset=Room.objects.all(), required=False, allow_null=True)
    room_name = serializers.CharField(source="room.name", read_only=True, default=None)

    class Meta:
        model = BookingGuest
        fields = ["id", "name", "phone", "email", "id_type", "id_type_label", "id_number",
                  "nationality", "notes", "room", "room_name", "start", "end", "rate"]
        read_only_fields = ["id", "room_name"]

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Each guest's name is required.")
        return value

    def validate_phone(self, value):
        value = _normalize_phone(value)
        if value and not _valid_phone(value):
            raise serializers.ValidationError("Enter a valid phone number.")
        return value

    def validate_email(self, value):
        return value.strip().lower()

    def validate_id_number(self, value):
        return value.strip()

    def validate_nationality(self, value):
        return value.strip()

    def validate_notes(self, value):
        return value.strip()

    def validate_rate(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("The room rate can't be negative.")
        return value

    def validate(self, attrs):
        if attrs.get("id_number") and not attrs.get("id_type"):
            attrs["id_type"] = Booking.IdType.NATIONAL_ID
        start, end = attrs.get("start"), attrs.get("end")
        if (start and not end) or (end and not start):
            raise serializers.ValidationError(
                {"end": "Give both a check-in and a check-out, or leave both empty to follow the booking."}
            )
        if start and end and end <= start:
            raise serializers.ValidationError({"end": "The check-out must be after the check-in."})
        return attrs


# Channels real money moves through — "pay later" is a zero-amount marker a
# check-in leaves behind, not somewhere cash in or out can flow. Compared
# against the raw value, not Method.LATER, so a partially-synced deploy with
# an older models.py still boots.
# Real money channels — 'later' marks a pay-later row, 'voucher' redeems
# house-held credit and 'balance' marks a charge settled from the balance
# already held on the booking; none is a channel money moves through.
MONEY_METHODS = [m for m in BookingPayment.Method.values if m not in ("later", "voucher", "balance")]


class BookingPaymentSerializer(serializers.ModelSerializer):
    """One payment row. `guest` is the party position on write: 0 = main guest,
    n = the nth extra guest (companions[n-1])."""

    guest = serializers.IntegerField(min_value=0, required=False, default=0, write_only=True)
    # A till session the payment files into instead of the one open now — how a
    # backdated payment lands in the till of the receptionist who held the money.
    till = serializers.IntegerField(min_value=1, required=False, write_only=True)
    payer = serializers.SerializerMethodField()
    # 'balance' and 'voucher' rows are written by the pay and redeem-credit
    # actions only — the desk can't hand-write one through a booking's
    # payments list (a 'voucher' row with no vouchers behind it would read as
    # settled money the house never held).
    method = serializers.ChoiceField(
        choices=[m for m in BookingPayment.Method.choices if m[0] not in ("balance", "voucher")])
    method_label = serializers.CharField(source="get_method_display", read_only=True)
    package_name = serializers.CharField(source="package.name", read_only=True, default=None)
    voided_by_name = serializers.SerializerMethodField()
    created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = BookingPayment
        fields = ["id", "guest", "companion", "payer", "amount", "method", "method_label",
                  "receipt_number", "reference", "note", "paid_at", "till", "prepayment",
                  "package", "package_name",
                  "extended_nights", "voided_at", "void_reason", "voided_by_name",
                  "created_by", "created_by_name", "created_at"]
        read_only_fields = ["id", "companion", "payer", "method_label", "receipt_number",
                            "prepayment", "package", "package_name", "extended_nights",
                            "voided_at", "void_reason", "voided_by_name", "created_by",
                            "created_by_name", "created_at"]

    def get_payer(self, obj):
        return obj.companion.name if obj.companion_id else obj.booking.guest_name

    def get_voided_by_name(self, obj):
        return obj.voided_by.get_full_name() if obj.voided_by_id else None

    def get_created_by_name(self, obj):
        return obj.created_by.get_full_name() if obj.created_by_id else None

    def validate(self, attrs):
        """'later' rows are markers only — they must carry a zero amount, while
        every real money channel names a positive one."""
        later = attrs.get("method") == "later"
        amount = attrs.get("amount")
        if later and amount not in (None, Decimal(0)):
            raise serializers.ValidationError({"amount": "A pay-later marker carries no amount."})
        if not later and amount is not None and amount <= 0:
            raise serializers.ValidationError({"amount": "The amount must be more than zero."})
        return attrs

    def validate_reference(self, value):
        return value.strip()

    def validate_note(self, value):
        return value.strip()


class BookingPackageSerializer(serializers.ModelSerializer):
    """One package picked for a guest on a booking. `guest` is the party
    position on write: 0 = main guest, n = companions[n-1] — the same key
    payments use. name/amount snapshot from the catalogue package at sale."""

    guest = serializers.IntegerField(min_value=0, required=False, default=0, write_only=True)
    payer = serializers.SerializerMethodField()

    class Meta:
        model = BookingPackage
        fields = ["id", "guest", "package", "payer", "name", "amount", "created_at"]
        read_only_fields = ["id", "payer", "name", "amount", "created_at"]

    def get_payer(self, obj):
        return obj.companion.name if obj.companion_id else obj.booking.guest_name


class ReferralSerializer(serializers.ModelSerializer):
    """A referrer and the new client's booking they sent. The commission matures
    day by day with the client's room payments — `matured` is what's earned on
    the days paid in full so far, `paid_out` what the referrer already
    collected, and `maturity` turns matured once every billed day is covered
    (a cancelled booking voids it)."""

    guest_name = serializers.CharField(source="booking.guest_name", read_only=True)
    guest_phone = serializers.CharField(source="booking.guest_phone", read_only=True)
    room_name = serializers.CharField(source="booking.room.name", read_only=True, default=None)
    booking_status = serializers.CharField(source="booking.status", read_only=True)
    booking_status_label = serializers.CharField(source="booking.get_status_display", read_only=True)
    maturity = serializers.SerializerMethodField()
    maturity_label = serializers.SerializerMethodField()
    paid = serializers.SerializerMethodField()
    billed = serializers.SerializerMethodField()
    commission = serializers.SerializerMethodField()
    matured = serializers.SerializerMethodField()
    paid_out = serializers.SerializerMethodField()
    days_total = serializers.SerializerMethodField()
    days_matured = serializers.SerializerMethodField()
    commission_per_day = serializers.SerializerMethodField()
    # The agreed per-day commission — writes the model's `commission`; null
    # leaves it on the room's own per-day commission.
    commission_override = serializers.DecimalField(
        source="commission", max_digits=10, decimal_places=2, required=False, allow_null=True
    )
    redeemed_by_name = serializers.CharField(source="redeemed_by.get_full_name", read_only=True, default=None)

    class Meta:
        model = Referral
        fields = [
            "id", "booking", "guest_name", "guest_phone", "room_name",
            "booking_status", "booking_status_label",
            "referrer_name", "referrer_phone", "note", "voucher_code",
            "payout_method", "auto_payout",
            "maturity", "maturity_label", "paid", "billed", "commission",
            "matured", "paid_out", "days_total", "days_matured", "commission_override",
            "commission_per_day",
            "redeemed_at", "redeemed_by", "redeemed_by_name", "created_at",
        ]
        read_only_fields = [
            "id", "booking", "guest_name", "guest_phone", "room_name",
            "booking_status", "booking_status_label", "voucher_code",
            "maturity", "maturity_label", "paid", "billed", "commission",
            "matured", "paid_out", "days_total", "days_matured",
            "commission_per_day",
            "redeemed_at", "redeemed_by", "redeemed_by_name", "created_at",
        ]

    def validate_commission_override(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("The commission can't be negative.")
        return value

    def validate(self, attrs):
        # A redeemed voucher is handed over — its referrer and amount are locked.
        if self.instance and self.instance.redeemed_at:
            raise serializers.ValidationError({"detail": "This voucher was already redeemed — its details are locked."})
        if "note" in attrs:
            attrs["note"] = attrs["note"].strip()
        if "referrer_name" in attrs:
            attrs["referrer_name"] = attrs["referrer_name"].strip()
        if "referrer_phone" in attrs:
            phone = _normalize_phone(attrs["referrer_phone"])
            if phone:
                if not _valid_phone(phone):
                    raise serializers.ValidationError({"referrer_phone": "Enter a valid phone number."})
                if self.instance and _phone_tail(phone) == _phone_tail(self.instance.booking.guest_phone):
                    raise serializers.ValidationError({"referrer_phone": "The referrer can't be the guest themself."})
            attrs["referrer_phone"] = phone
        return attrs

    def get_maturity(self, obj):
        return obj.maturity

    def get_maturity_label(self, obj):
        return Referral.Maturity(obj.maturity).label

    def get_paid(self, obj):
        return str(obj.paid_amount)

    def get_billed(self, obj):
        return str(obj.room_bill)

    def get_commission(self, obj):
        """The voucher's full value once it matures — the per-day commission
        (the agreed rate when one's been settled at the desk, else the room's
        own) for every billed day of the stay. The pricing follows the
        booking's dates, so extensions and shortenings reprice it like the
        bill."""
        return str(obj.full_commission)

    def get_commission_per_day(self, obj):
        return str(obj.daily_commission)

    def get_matured(self, obj):
        return str(obj.matured_commission)

    def get_paid_out(self, obj):
        return str(obj.paid_out)

    def get_days_total(self, obj):
        return obj.booking.billed_nights

    def get_days_matured(self, obj):
        return str(obj.days_matured)

    def to_representation(self, obj):
        # Hand-built read path — identical shape, a fraction of the CPU.
        return _referral_dict(obj)


class ReferralPayoutSerializer(serializers.Serializer):
    """A commission payout to a referrer — the amount handed over and the
    channel it left through. Recorded as a commission expense on the open till."""

    amount = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0.01"))
    method = serializers.ChoiceField(choices=Expense.Method.choices)

    def validate(self, attrs):
        referral = self.context["referral"]
        outstanding = referral.outstanding_commission
        if attrs["amount"] > outstanding:
            raise serializers.ValidationError(
                {"amount": f"Only {outstanding} has matured and is still unpaid on this voucher."}
            )
        return attrs


class VoucherSerializer(serializers.ModelSerializer):
    """House-held client credit on a booking — read-only; issued by checkout,
    cancellation or a room change, redeemed on a later stay at the desk."""

    kind_label = serializers.CharField(source="get_kind_display", read_only=True)
    redeemed_by_name = serializers.CharField(source="redeemed_by.get_full_name", read_only=True, default=None)

    class Meta:
        model = Voucher
        fields = ["id", "code", "kind", "kind_label", "key", "guest_name", "amount", "redeemed_at", "redeemed_by", "redeemed_by_name", "redeemed_booking", "created_at"]
        read_only_fields = fields


class ExtraPackageSerializer(serializers.ModelSerializer):
    """A branch's extra package — `image` accepts a file on write or null to clear it."""

    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=False, allow_null=True, default=_UserBranchDefault()
    )
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    category_label = serializers.CharField(source="get_category_display", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    image = serializers.ImageField(required=False, allow_null=True)

    class Meta:
        model = ExtraPackage
        fields = [
            "id", "branch", "branch_name", "category", "category_label",
            "name", "description", "amount", "image",
            "status", "status_label", "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # Relative URL — the frontend serves /media itself (dev proxy / same origin).
        data["image"] = instance.image.url if instance.image else None
        return data

    def validate_name(self, value):
        return value.strip()

    def validate_amount(self, value):
        if value < 0:
            raise serializers.ValidationError("The amount can't be negative.")
        return value

    def validate_image(self, value):
        if value and value.size > MAX_PHOTO_BYTES:
            raise serializers.ValidationError("This picture is too large — keep it under 3 MB.")
        return value


class BookingSerializer(serializers.ModelSerializer):
    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=False, allow_null=True, default=_UserBranchDefault()
    )
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    # Optional on reservations — they can book ahead unallocated and get a room at check-in.
    room = serializers.PrimaryKeyRelatedField(queryset=Room.objects.all(), required=False, allow_null=True)
    room_name = serializers.CharField(source="room.name", read_only=True, default=None)
    kind = serializers.ChoiceField(choices=Booking.Kind.choices, required=False, default=Booking.Kind.RESERVATION)
    kind_label = serializers.CharField(source="get_kind_display", read_only=True)
    status = serializers.ChoiceField(choices=Booking.Status.choices, required=False)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    guest_id_type = serializers.ChoiceField(choices=Booking.IdType.choices, required=False, allow_blank=True)
    guest_id_type_label = serializers.CharField(source="get_guest_id_type_display", read_only=True, default=None)
    companions = BookingGuestSerializer(many=True, required=False)
    payments = BookingPaymentSerializer(many=True, required=False)
    packages = BookingPackageSerializer(many=True, required=False, source="extra_packages")
    nights = serializers.SerializerMethodField()
    bill = serializers.SerializerMethodField()
    tax = serializers.SerializerMethodField()
    paid = serializers.SerializerMethodField()
    balance = serializers.SerializerMethodField()
    earned = serializers.SerializerMethodField()
    due = serializers.SerializerMethodField()
    held = serializers.SerializerMethodField()
    nightly = serializers.SerializerMethodField()
    proceed_nights = serializers.SerializerMethodField()
    created_by_name = serializers.CharField(source="created_by.get_full_name", read_only=True, default=None)
    # Write-only referral capture — the person who sent this client, for new guests.
    referrer_name = serializers.CharField(write_only=True, required=False, allow_blank=True)
    referrer_phone = serializers.CharField(write_only=True, required=False, allow_blank=True)
    # An agreed per-day commission; null/omitted keeps the room's per-day rate.
    referrer_commission = serializers.DecimalField(
        write_only=True, required=False, allow_null=True, max_digits=10, decimal_places=2
    )
    # The check-in's commission payout choice — 'paid' hands over whatever the
    # client's payment matured (every billed day covered in full earns its day
    # of the voucher), 'partial' a named amount out of it, 'not_paid' leaves it
    # to settle automatically as the client's money covers each day. `method`
    # is the channel payouts leave through (cash by default) — it stays on the
    # referral and auto-payouts reuse it.
    referrer_payout_status = serializers.ChoiceField(
        write_only=True, required=False, choices=["paid", "partial", "not_paid"]
    )
    referrer_payout_method = serializers.ChoiceField(
        write_only=True, required=False, choices=Expense.Method.choices
    )
    referrer_payout_amount = serializers.DecimalField(
        write_only=True, required=False, allow_null=True, max_digits=10, decimal_places=2
    )
    # A desk note on the referral — lands on the Referral row when one is saved.
    referrer_note = serializers.CharField(write_only=True, required=False, allow_blank=True, max_length=200)
    # Checking a client into a room a reservation still holds — `displace` names
    # that holding booking; it gives the room up: `displace_to` reallocates it
    # there, null leaves it roomless. Everything else on the booking stays put.
    displace = serializers.PrimaryKeyRelatedField(
        queryset=Booking.objects.all(), required=False, write_only=True
    )
    displace_to = serializers.PrimaryKeyRelatedField(
        queryset=Room.objects.all(), required=False, allow_null=True, write_only=True
    )
    referral = ReferralSerializer(read_only=True)
    vouchers = VoucherSerializer(many=True, read_only=True)
    # Writable so the desk can backdate a registration or fix the checkout
    # stamp — auto_now_add only fires on INSERT, so PATCH values persist.
    actual_end = serializers.DateTimeField(required=False, allow_null=True)
    # Read-only — checkout records it so a re-check-in restores the span.
    pre_checkout_end = serializers.DateTimeField(read_only=True)
    created_at = serializers.DateTimeField(required=False)

    class Meta:
        model = Booking
        fields = [
            "id", "branch", "branch_name", "room", "room_name",
            "guest_name", "guest_phone", "guest_email",
            "guest_id_type", "guest_id_type_label", "guest_id_number",
            "guest_nationality", "guests", "guest_notes", "companions", "payments", "packages",
            "kind", "kind_label", "status", "status_label",
            "start", "end", "actual_end", "pre_checkout_end", "nights", "deposit", "tax_reference", "rate", "bill", "tax", "paid", "balance",
            "earned", "due", "held", "nightly", "proceed_nights",
            "referrer_name", "referrer_phone", "referrer_commission",
            "referrer_payout_status", "referrer_payout_method", "referrer_payout_amount",
            "referrer_note",
            "displace", "displace_to",
            "referral", "vouchers",
            "created_by", "created_by_name", "created_at",
        ]
        read_only_fields = ["id", "created_by"]

    def get_nights(self, obj):
        return obj.billed_nights

    def get_bill(self, obj):
        """Estimated charge — every distinct room × its billed nights; a companion's own
        period overrides the booking's, and a shared room bills for the longest stay.
        A stay past checkout never adds nights on its own — the next day bills once
        the desk proceeds or extends it. A day rest is a flat rate per room whatever
        the hours — the room's own day-rest rate when it has one, the nightly rate
        otherwise. An agreed `rate` settled at the desk replaces the listed price
        for that room's booked nights."""
        return str(obj.bill_total)

    def get_tax(self, obj):
        """The 16% VAT share of the bill once it carries a tax reference —
        invoiced tax counts as settled, so it shows inside `paid`."""
        return str(obj.tax_vat)

    def get_paid(self, obj):
        """Money settled — the reservation deposit, every recorded payment,
        and the VAT share of a bill carrying a tax reference."""
        return str(obj.paid_total)

    def get_balance(self, obj):
        """What's left on the booked stay — negative means they've overpaid."""
        return str(Decimal(self.get_bill(obj)) - Decimal(self.get_paid(obj)))

    def get_earned(self, obj):
        """The billed account — what the stay owes as written: the booked
        span plus packages. Nothing accrues night by night — a stay past
        checkout stands on its booked bill until the desk extends it."""
        return str(obj.earned_total)

    def get_due(self, obj):
        """Owed on the bill — `earned` past what's settled."""
        return str(obj.due_total)

    def get_held(self, obj):
        """Advance held — settled past `earned`; an early checkout releases
        the slice beyond the repriced bill."""
        return str(obj.held_total)

    def get_nightly(self, obj):
        """The stay's effective nightly rate — the agreed `rate`, else the
        room's listed price; a day rest's flat charge. A branch billing
        listed prices only always reads the room's card."""
        return str(obj.nightly_rate)

    def get_proceed_nights(self, obj):
        """Nights the held advance buys to reach the next checkout boundary —
        0 when the stay can't proceed on its own money."""
        return obj.proceed_nights

    def to_representation(self, obj):
        # Hand-built read path — identical shape, a fraction of the CPU.
        return _booking_dict(obj)

    def validate_guest_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("The guest's name is required.")
        return value

    def validate_guest_phone(self, value):
        value = _normalize_phone(value)
        if value and not _valid_phone(value):
            raise serializers.ValidationError("Enter a valid phone number.")
        return value

    def validate_guest_email(self, value):
        return value.strip().lower()

    def validate_guest_id_number(self, value):
        return value.strip()

    def validate_guest_nationality(self, value):
        return value.strip()

    def validate_guest_notes(self, value):
        return value.strip()

    def validate_guests(self, value):
        if not 1 <= value <= 30:
            raise serializers.ValidationError("Guests must be between 1 and 30.")
        return value

    def validate_deposit(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("The deposit can't be negative.")
        return value

    def validate_rate(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("The room rate can't be negative.")
        return value

    def validate_tax_reference(self, value):
        return value.strip()

    def validate_referrer_commission(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("The commission can't be negative.")
        return value

    def validate(self, attrs):
        user_branch = self.context.get("user_branch")
        if self.instance:
            branch = self.instance.branch if user_branch else (attrs.get("branch") or self.instance.branch)
        else:
            branch = user_branch or attrs.get("branch")
        room = attrs.get("room", getattr(self.instance, "room", None))
        start = attrs.get("start", getattr(self.instance, "start", None))
        end = attrs.get("end", getattr(self.instance, "end", None))

        if branch is None:
            raise serializers.ValidationError({"branch": "Pick a branch for this booking."})
        # Only reservations may skip the room — a guest being checked in needs
        # somewhere to sleep, so stays and day rests still require one.
        kind = attrs.get("kind", getattr(self.instance, "kind", Booking.Kind.RESERVATION))
        if room is None and kind != Booking.Kind.RESERVATION:
            raise serializers.ValidationError({"room": "Pick a room for this booking."})
        if room and room.branch_id != branch.id:
            raise serializers.ValidationError({"room": "That room doesn't belong to this branch."})
        if room and room.status != Room.Status.ACTIVE:
            raise serializers.ValidationError({"room": f"{room.name} is {room.get_status_display().lower()} and can't be booked."})
        if start and end and end <= start:
            raise serializers.ValidationError({"end": "The check-out must be after the move-in time."})

        # A new booking can't overlap another live booking on the same room.
        # Extra guests' own rooms are checked again below, after the room rules.
        if room and start and end:
            other = _room_clash(room, start, end, getattr(self.instance, "pk", None))
            if other:
                # A check-in can take a room a reservation still holds — the
                # holding booking gives it up: `displace_to` reallocates it,
                # or it's left roomless keeping everything else on it.
                bumped = (
                    self.instance is None
                    and other.status == Booking.Status.RESERVED
                    and attrs.get("displace") == other
                )
                if not bumped:
                    raise serializers.ValidationError(
                        {"room": f"{room.name} is already {other.status} for that period ({other.guest_name})."}
                    )
                relocate = attrs.get("displace_to")
                if relocate is None and other.kind != Booking.Kind.RESERVATION:
                    raise serializers.ValidationError(
                        {"displace_to": f"{other.guest_name}'s booking needs a room — pick where they move."}
                    )
                if relocate is not None:
                    if relocate.pk == room.pk:
                        raise serializers.ValidationError(
                            {"displace_to": f"{other.guest_name} can't move into the room being taken."}
                        )
                    if branch and relocate.branch_id != branch.id:
                        raise serializers.ValidationError(
                            {"displace_to": "That room doesn't belong to this branch."}
                        )
                    if relocate.status != Room.Status.ACTIVE:
                        raise serializers.ValidationError(
                            {"displace_to": f"{relocate.name} is {relocate.get_status_display().lower()} and can't be booked."}
                        )
                    clash = _room_clash(relocate, other.start, other.end, other.pk)
                    if clash:
                        raise serializers.ValidationError(
                            {"displace_to": f"{relocate.name} is already {clash.status} for that period ({clash.guest_name})."}
                        )

        # An ID number without a document type defaults to a national ID.
        if attrs.get("guest_id_number") and not attrs.get(
            "guest_id_type", getattr(self.instance, "guest_id_type", None)
        ):
            attrs["guest_id_type"] = Booking.IdType.NATIONAL_ID

        # Registration is one guest at a time — extra guests book separately.
        # Companion edits stay valid for bookings that already carry them.
        companions = attrs.get("companions")
        if companions is not None:
            if self.instance is None and len(companions):
                raise serializers.ValidationError(
                    {"companions": "Register one guest at a time — book each extra guest separately."}
                )
            total = attrs.get("guests", getattr(self.instance, "guests", 1))
            if len(companions) > max(0, total - 1):
                raise serializers.ValidationError(
                    {"companions": f"You listed {len(companions)} extra guests, but the party is only {total} people."}
                )

        # Extra guests may take their own rooms — each must be bookable for that guest's
        # own period (falling back to the booking's) and different from the main room.
        # Each becomes a separate client on create, so two guests can't hold the same one.
        seen = set()
        for c in companions or []:
            r = c.get("room")
            if not r:
                continue
            c_start, c_end = c.get("start") or start, c.get("end") or end
            if branch and r.branch_id != branch.id:
                raise serializers.ValidationError({"companions": f"{r.name} doesn't belong to this branch."})
            if r.status != Room.Status.ACTIVE:
                raise serializers.ValidationError({"companions": f"{r.name} is {r.get_status_display().lower()} and can't be booked."})
            if room and r.id == room.id:
                raise serializers.ValidationError({"companions": f"{r.name} is the main room — leave that guest's room empty to share it."})
            if r.id in seen:
                raise serializers.ValidationError(
                    {"companions": f"{r.name} is picked for two guests — give each their own room, or leave it empty to share the main room."}
                )
            seen.add(r.id)
            if c_start and c_end:
                other = _room_clash(r, c_start, c_end, getattr(self.instance, "pk", None))
                if other:
                    raise serializers.ValidationError(
                        {"companions": f"{r.name} is already {other.status} for that period ({other.guest_name})."}
                    )

        # A payment's `guest` must point inside the party: 0 = main guest, n = companions[n-1].
        payments = attrs.get("payments")
        if payments is not None:
            limit = len(companions) if companions is not None else (
                self.instance.companions.count() if self.instance else 0
            )
            for p in payments:
                if p.get("guest", 0) > limit:
                    raise serializers.ValidationError(
                        {"payments": "A payment points at a guest who isn't in this booking."}
                    )

        # Package picks use the same party-position key as payments; each one
        # names a catalogue package from this branch that's still on sale.
        packages = attrs.get("extra_packages")
        if packages is not None:
            limit = len(companions) if companions is not None else (
                self.instance.companions.count() if self.instance else 0
            )
            for p in packages:
                if p.get("guest", 0) > limit:
                    raise serializers.ValidationError(
                        {"packages": "A package points at a guest who isn't in this booking."}
                    )
                pkg = p.get("package")
                if pkg is None:
                    raise serializers.ValidationError({"packages": "Pick which package each selection is."})
                if branch and pkg.branch_id != branch.id:
                    raise serializers.ValidationError({"packages": f"{pkg.name} doesn't belong to this branch."})
                if pkg.status != ExtraPackage.Status.ACTIVE:
                    raise serializers.ValidationError({"packages": f"{pkg.name} is suspended and can't be sold."})

        # Referral fields are optional — the phone's shape is only checked when
        # it's given, and the referrer can't be the guest themself.
        ref_name = (attrs.get("referrer_name") or "").strip()
        ref_phone = _normalize_phone(attrs.get("referrer_phone"))
        if ref_phone:
            if not _valid_phone(ref_phone):
                raise serializers.ValidationError({"referrer_phone": "Enter a valid phone number."})
            guest_phone = attrs.get("guest_phone", getattr(self.instance, "guest_phone", ""))
            if guest_phone and _phone_tail(ref_phone) == _phone_tail(guest_phone):
                raise serializers.ValidationError({"referrer_phone": "The referrer can't be the guest themself."})
        if ref_name or ref_phone:
            attrs["referrer_name"] = ref_name
            attrs["referrer_phone"] = ref_phone

        # Status follows the booking kind on create unless a valid live status was sent.
        if self.instance is None:
            kind = attrs.get("kind", Booking.Kind.RESERVATION)
            default = Booking.Status.RESERVED if kind == Booking.Kind.RESERVATION else Booking.Status.OCCUPIED
            sent = attrs.get("status")
            attrs["status"] = sent if sent in Booking.ACTIVE_STATUSES else default
            # A suspended client can't take new bookings — the hold is keyed the
            # same way the clients directory groups guests.
            key = _client_key_of(
                attrs.get("guest_name", ""), attrs.get("guest_phone", ""),
                attrs.get("guest_email", ""), attrs.get("guest_id_number", ""),
            )
            if ClientSuspension.objects.filter(branch=branch, key=key).exists():
                raise serializers.ValidationError(
                    {"detail": "This client's account is suspended — they can't make new bookings."}
                )
        return attrs

    @staticmethod
    def _save_payments(booking, people, payments, created_by=None):
        """Writes payments against `people` — the party list. `guest` on a payment is its
        party position: 0 = main guest, n = people[n-1]. A member that's a Booking
        (an extra guest with their own room) receives the payment on their own
        booking; a BookingGuest lands it on the main booking under their name.
        `created_by` is the staff member whose code approved taking the money."""
        buckets = {}
        for p in payments:
            gi = p.pop("guest", 0)
            till = p.pop("till", None)
            member = people[gi - 1] if gi else None
            if isinstance(member, Booking):
                target, p["companion"] = member, None
            else:
                target, p["companion"] = booking, member
            buckets.setdefault(target, []).append((p, till))
        for b, rows in buckets.items():
            # Money taken while the booking is still reserved is a prepayment —
            # a pay-later marker is just intent, not money held ahead.
            ahead = b.status == Booking.Status.RESERVED
            BookingPayment.objects.bulk_create(
                BookingPayment(booking=b, created_by=created_by, prepayment=ahead and p.get("method") != "later", **p) for p, _ in rows
            )
            # bulk_create skips save(), so the receipt numbers get stamped on after.
            for p in BookingPayment.objects.filter(booking=b, receipt_number__isnull=True):
                p.save()
            # Each row files into its session — the picked till when named,
            # else the one whose window held the paid time, re-created around
            # it when no session ran then: money dated into the past lands in
            # that day's till report, not the one open now. created_at is the
            # stamp the till report buckets on.
            if any(till is not None or data.get("paid_at") is not None for data, till in rows):
                # bulk_create doesn't hand back pks on MySQL — the rows just
                # written are the newest on the booking, back in insert order.
                made = list(reversed(
                    BookingPayment.objects.filter(booking=b).order_by("-pk")[:len(rows)]
                ))
                for (data, till), p in zip(rows, made):
                    if till is not None:
                        session = TillSession.objects.filter(pk=till, branch=b.branch).first()
                        if session is None:
                            raise serializers.ValidationError(
                                {"payments": "That till session doesn't exist here."}
                            )
                    else:
                        session = TillSession.filing_for(b.branch, data.get("paid_at"))
                    if session is not None:
                        BookingPayment.objects.filter(pk=p.pk).update(
                            created_at=session.stamp_inside(p.paid_at)
                        )

    @staticmethod
    def _save_packages(booking, people, packages):
        """Writes package picks against `people` — the same party-position key as
        payments. The catalogue name/price snapshot onto each row so the bill
        stays put even if the package is later edited or removed."""
        rows = []
        for p in packages:
            gi = p.get("guest", 0)
            pkg = p["package"]
            member = people[gi - 1] if gi else None
            target, companion = (member, None) if isinstance(member, Booking) else (booking, member)
            rows.append(BookingPackage(
                booking=target, companion=companion,
                package=pkg, name=pkg.name, amount=pkg.amount,
            ))
        BookingPackage.objects.bulk_create(rows)

    @staticmethod
    def _settle_payout(referral, status, amount, created_by=None):
        """The check-in's commission payout choice — 'paid' hands over whatever
        the client's payment matured (a day of the voucher for every billed day
        covered in full), 'partial' a named amount out of it, 'not_paid' leaves
        it to auto-pay as the client's money covers each day. Paying out needs
        an open till, like every other movement of money."""
        if not status or status == "not_paid":
            return
        session = TillSession.objects.filter(branch=referral.branch, closed_at__isnull=True).first()
        if session is None:
            raise serializers.ValidationError(
                {"detail": "The till is closed — the commission can't be paid out now."}
            )
        outstanding = referral.outstanding_commission
        if status == "paid":
            if outstanding <= 0:
                raise serializers.ValidationError(
                    {"referrer_payout_status": "Nothing is payable — a day's commission matures once the client pays that day's rate in full, and what's paid out can't be paid twice."}
                )
            referral.record_payout(outstanding, session, created_by=created_by)
            return
        if amount is None or amount <= 0:
            raise serializers.ValidationError({"referrer_payout_amount": "Enter the amount to pay out."})
        if amount > outstanding:
            raise serializers.ValidationError(
                {"referrer_payout_amount": f"Only {outstanding} is still payable — the rest either isn't matured yet or is already paid out."}
            )
        referral.record_payout(amount, session, created_by=created_by)

    def create(self, validated_data):
        # Registration is one guest at a time — validate() rejects extra guests.
        validated_data.pop("companions", None)
        payments = validated_data.pop("payments", [])
        packages = validated_data.pop("extra_packages", [])
        ref_name = validated_data.pop("referrer_name", "")
        ref_phone = validated_data.pop("referrer_phone", "")
        ref_commission = validated_data.pop("referrer_commission", None)
        ref_payout_status = validated_data.pop("referrer_payout_status", None)
        ref_payout_method = validated_data.pop("referrer_payout_method", None)
        ref_payout_amount = validated_data.pop("referrer_payout_amount", None)
        ref_note = validated_data.pop("referrer_note", "")
        displace = validated_data.pop("displace", None)
        displace_to = validated_data.pop("displace_to", None)
        with transaction.atomic():
            # Lock the booked room, then re-check overlaps — two concurrent creates
            # otherwise both pass validate() and double-book the room.
            room = validated_data.get("room")
            _lock_rooms({r.pk for r in (room, displace_to) if r is not None})
            if room:
                other = _room_clash(room, validated_data["start"], validated_data["end"])
                if (
                    other is not None
                    and other.status == Booking.Status.RESERVED
                    and displace is not None
                    and displace.pk == other.pk
                ):
                    # The holding reservation gives the room up — moved to
                    # `displace_to` or left roomless; the clash re-check below
                    # then clears it like any other freed room.
                    other = Booking.objects.select_for_update().get(pk=other.pk)
                    if displace_to is None and other.kind != Booking.Kind.RESERVATION:
                        raise serializers.ValidationError(
                            {"displace_to": f"{other.guest_name}'s booking needs a room — pick where they move."}
                        )
                    if displace_to is not None:
                        clash = _room_clash(displace_to, other.start, other.end, other.pk)
                        if clash:
                            raise serializers.ValidationError(
                                {"displace_to": f"{displace_to.name} is already {clash.status} for that period ({clash.guest_name})."}
                            )
                    other.room = displace_to
                    other.save(update_fields=["room", "updated_at"])
            _check_room_clashes(room, validated_data["start"], validated_data["end"], [])
            # One registered guest per booking — the headcount is always 1.
            validated_data["guests"] = 1
            # auto_now_add overwrites created_at on INSERT — apply a sent one after.
            backdate = validated_data.pop("created_at", None)
            booking = Booking.objects.create(**validated_data)
            if backdate is not None:
                Booking.objects.filter(pk=booking.pk).update(created_at=backdate)
                booking.created_at = backdate
            self._save_payments(booking, [], payments, created_by=validated_data.get("created_by"))
            self._save_packages(booking, [], packages)
            if ref_name or ref_phone:
                referral = Referral.objects.create(
                    branch=booking.branch, booking=booking,
                    referrer_name=ref_name, referrer_phone=ref_phone,
                    commission=ref_commission,
                    note=ref_note.strip(),
                    payout_method=ref_payout_method or Expense.Method.CASH,
                    # Later payments settle what's still owed automatically.
                    auto_payout=True,
                )
                self._settle_payout(referral, ref_payout_status, ref_payout_amount, created_by=validated_data.get("created_by"))
                # 'not_paid' (or a flow that sends no payout choice) leaves the
                # voucher to auto-pay — money the client already handed over
                # settles what it matured on the spot.
                if not ref_payout_status or ref_payout_status == "not_paid":
                    referral.auto_settle(created_by=validated_data.get("created_by"))
        return booking

    def update(self, instance, validated_data):
        # `created_by` rides in as a save() kwarg carrying the approving staff
        # member — it's for the payments written below, not the booking row.
        actor = validated_data.pop("created_by", None) or self.context["request"].user
        companions = validated_data.pop("companions", None)
        payments = validated_data.pop("payments", None)
        packages = validated_data.pop("extra_packages", None)
        ref_name = validated_data.pop("referrer_name", None)
        ref_phone = validated_data.pop("referrer_phone", None)
        ref_commission_sent = "referrer_commission" in validated_data
        ref_commission = validated_data.pop("referrer_commission", None)
        ref_payout_status = validated_data.pop("referrer_payout_status", None)
        ref_payout_method = validated_data.pop("referrer_payout_method", None)
        ref_payout_amount = validated_data.pop("referrer_payout_amount", None)
        ref_note_sent = "referrer_note" in validated_data
        ref_note = validated_data.pop("referrer_note", None)
        # Displacement is a create-time act — an edit never takes another booking's room.
        validated_data.pop("displace", None)
        validated_data.pop("displace_to", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        # Companion dicts, or the booking's existing companions as dict-shaped rows.
        comp_rows = companions if companions is not None else [
            {"room": c.room, "start": c.start, "end": c.end} for c in instance.companions.all()
        ]
        with transaction.atomic():
            # Lock the booking row so concurrent edits to it serialize too.
            Booking.objects.select_for_update().filter(pk=instance.pk).exists()
            room_ids = ({instance.room_id} if instance.room_id else set()) | {c["room"].pk for c in comp_rows if c.get("room")}
            _lock_rooms(room_ids)
            _check_room_clashes(instance.room, instance.start, instance.end, comp_rows, instance)
            instance.save()
            if ref_name or ref_phone:
                # The agreed amount only changes when the field was actually
                # sent — an older client updating just the name keeps the override.
                defaults = {"branch": instance.branch, "referrer_name": ref_name or "", "referrer_phone": ref_phone or ""}
                if ref_commission_sent:
                    defaults["commission"] = ref_commission
                if ref_note_sent:
                    defaults["note"] = (ref_note or "").strip()
                if ref_payout_method:
                    defaults["payout_method"] = ref_payout_method
                referral, ref_created = Referral.objects.update_or_create(booking=instance, defaults=defaults)
                if ref_created:
                    # Like a referral named at registration — later payments
                    # settle what's still owed automatically, and money the
                    # client already paid settles what it matured on the spot.
                    referral.auto_payout = True
                    referral.save(update_fields=["auto_payout"])
                    referral.auto_settle(created_by=actor)
            # When companions or payments are sent, the whole list is replaced — payment
            # guests map onto the party that results (new or existing).
            if companions is not None:
                instance.companions.all().delete()
            if payments is not None:
                # The replace only covers rows the desk can write — 'voucher'
                # and 'balance' rows belong to the redeem-credit and pay
                # flows, so dropping them here would orphan the credit they
                # stand for (redeemed vouchers with no row on the ledger).
                instance.payments.exclude(method__in=(
                    BookingPayment.Method.VOUCHER, BookingPayment.Method.BALANCE)).delete()
            if packages is not None:
                instance.extra_packages.all().delete()
            if companions is not None or payments is not None or packages is not None:
                people = (
                    [BookingGuest.objects.create(booking=instance, **c) for c in companions]
                    if companions is not None else list(instance.companions.all())
                )
                self._save_payments(instance, people, payments or [], created_by=actor)
                self._save_packages(instance, people, packages or [])
            # Any edit can shift the bill or the settled money — rate, room,
            # span, deposit, tax reference, payments — so the voucher is
            # re-cross-checked on every save: money that no longer covers the
            # bill claws paid payouts back, a newly settled bill pays out
            # through auto-pay, and a payout choice sent with the edit settles
            # on top of that.
            referral = Referral.objects.filter(booking=instance).first()
            if referral:
                referral.clawback_overpaid()
                if ref_payout_status:
                    self._settle_payout(referral, ref_payout_status, ref_payout_amount, created_by=actor)
                else:
                    referral.auto_settle(created_by=actor)
        _clear_prefetch(instance)
        return instance


class RoomChangeSerializer(serializers.Serializer):
    """A room move on a live booking. `option` settles the price difference on the
    unused nights — switch (same rate); refund, extend, voucher or keep when the
    new room is cheaper (keep leaves the balance on the booking as credit — no
    refund); topup, shorten or split when it costs more."""

    room = serializers.PrimaryKeyRelatedField(queryset=Room.objects.all())
    option = serializers.ChoiceField(choices=[
        "switch", "refund", "extend", "voucher", "keep", "topup", "shorten", "split",
    ])
    # `split` only — how many of the remaining nights to keep in the new room.
    nights = serializers.IntegerField(required=False, min_value=1)
    # The new room's agreed nightly rate — blank keeps its listed price. A
    # listed-prices-only branch bills the card whatever's sent.
    rate = serializers.DecimalField(
        max_digits=10, decimal_places=2, required=False, min_value=Decimal("0.01"))
    # `topup` only — what the desk actually collects; blank charges the full
    # shortfall, a smaller amount leaves the rest owing on the bill, a larger
    # one stays on the booking as advance credit, 0 collects nothing now.
    amount = serializers.DecimalField(
        max_digits=10, decimal_places=2, required=False, min_value=Decimal(0))
    # Money movement — the channel a top-up comes in or a refund leaves through.
    method = serializers.ChoiceField(choices=MONEY_METHODS, required=False)
    reference = serializers.CharField(required=False, allow_blank=True, max_length=60)


class CancelBookingSerializer(serializers.Serializer):
    """What happens to money already collected when a booking is cancelled —
    'refund' hands the paid balance back through a channel (the till must be
    open), 'voucher' turns it into a credit voucher the guest redeems on a
    future stay; 'keep' leaves it on record as a refund due."""

    settle = serializers.ChoiceField(choices=["keep", "refund", "voucher"], required=False, default="keep")
    method = serializers.ChoiceField(choices=MONEY_METHODS, required=False)
    reference = serializers.CharField(required=False, allow_blank=True, max_length=60)


class PaymentLegSerializer(serializers.Serializer):
    """One leg of a split payment — a guest settling through two channels at
    once (M-Pesa plus cash, say) records a payment row and receipt per leg."""

    amount = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0.01"))
    method = serializers.ChoiceField(choices=MONEY_METHODS)
    reference = serializers.CharField(required=False, allow_blank=True, max_length=60)


def _reject_mixed_payment(attrs):
    """A `payments` split carries each leg's own method/amount/reference —
    mixing it with the single-payment fields is a mistake."""
    if attrs.get("method") or attrs.get("amount") is not None or attrs.get("reference"):
        raise serializers.ValidationError(
            {"payments": "Split legs carry their own method and amount — send `payments` alone."}
        )


class CheckoutBookingSerializer(serializers.Serializer):
    """What happens to advance held when a guest leaves before their booked
    checkout — 'refund' hands it back through a channel (the till must be open)
    and the stay reprices to the nights slept; the default 'keep' holds it as
    client credit on the guest's rollup key; 'transfer' holds it on another
    client's account instead — `transfer` carries their rollup key."""

    settle = serializers.ChoiceField(choices=["keep", "refund", "transfer"], required=False, default="keep")
    method = serializers.ChoiceField(choices=MONEY_METHODS, required=False)
    reference = serializers.CharField(required=False, allow_blank=True, max_length=60)
    # `transfer` only — the rollup key of the client the advance moves to.
    transfer = serializers.CharField(required=False, allow_blank=True, max_length=140)


class ProceedBookingSerializer(serializers.Serializer):
    """`credit` keeps a guest in house past checkout when the held advance
    can't reach the next boundary — the extra nights accrue on their
    account instead of the stay stretching on its own money."""

    credit = serializers.BooleanField(required=False, default=False)


class PayBookingSerializer(serializers.Serializer):
    """A top-up on a live booking — one new payment row, or two through
    `payments` when the guest splits across channels. `extend_nights` also
    buys extra nights on the same room when it's free past checkout. A `later`
    method writes a zero marker instead — the charge stays on the bill; a
    `balance` method does the same but says the held balance settled it."""

    amount = serializers.DecimalField(required=False, max_digits=10, decimal_places=2, min_value=Decimal("0"))
    # 'voucher' rows are written by the redeem-credit action only — the desk
    # can't record credit payments by hand.
    method = serializers.ChoiceField(
        choices=[m for m in BookingPayment.Method.choices if m[0] != "voucher"],
        required=False,
    )
    reference = serializers.CharField(required=False, allow_blank=True, max_length=60)
    # A split payment — two legs, each its own channel, amount and code.
    payments = serializers.ListField(
        child=PaymentLegSerializer(), min_length=2, max_length=2, required=False
    )
    note = serializers.CharField(required=False, allow_blank=True, max_length=200)
    # When the money actually moved — blank means it was paid as it was recorded.
    paid_at = serializers.DateTimeField(required=False, allow_null=True)
    # The till session the money lands in — blank files it into the till open
    # now; picked, it can be a past session the payment is backdated into.
    till = serializers.IntegerField(required=False, min_value=1)
    # Buy extra nights on the same room — the payment covers the extension.
    extend_nights = serializers.IntegerField(required=False, min_value=1, max_value=365)
    # A negotiated charge for the extra nights — the bill reprices at the
    # room's nightly rate, so the difference lands as an adjustment row.
    extend_charge = serializers.DecimalField(
        required=False, max_digits=10, decimal_places=2, min_value=Decimal("0")
    )
    # Bill the guest for hours overstayed past checkout — a "Late check-out"
    # charge lands on the bill and this payment settles it in the same call.
    late_hours = serializers.IntegerField(required=False, min_value=1, max_value=720)
    late_charge = serializers.DecimalField(
        required=False, max_digits=10, decimal_places=2, min_value=Decimal("0.01")
    )

    def validate(self, attrs):
        """'later' rows are markers only — they carry no amount, while every
        real money channel names a positive one. A `payments` split replaces
        the single method/amount with two ready-made legs."""
        late_hours, late_charge = attrs.get("late_hours"), attrs.get("late_charge")
        if late_hours and late_charge is None:
            raise serializers.ValidationError({"late_charge": "Enter the late check-out charge."})
        if late_charge is not None and not late_hours:
            raise serializers.ValidationError({"late_hours": "Send the hours overstayed with the charge."})
        if attrs.get("extend_charge") is not None:
            if not attrs.get("extend_nights"):
                raise serializers.ValidationError({"extend_charge": "Send the extra nights with the charge."})
            # Both ride the first leg's `package` link — only one row can.
            if late_hours:
                raise serializers.ValidationError({"extend_charge": "A custom extension charge can't combine with a late check-out charge."})
        if attrs.get("payments") is not None:
            _reject_mixed_payment(attrs)
            return attrs
        if not attrs.get("method"):
            raise serializers.ValidationError({"method": "Pick how the payment comes in."})
        if attrs.get("amount") is None:
            raise serializers.ValidationError({"amount": "Enter the amount collected."})
        if attrs["method"] in ("later", "balance"):
            if attrs["amount"] != Decimal(0):
                raise serializers.ValidationError({"amount": "A marker payment carries no amount."})
        elif attrs["amount"] <= 0:
            raise serializers.ValidationError({"amount": "The amount must be more than zero."})
        return attrs


class PaymentEditSerializer(serializers.Serializer):
    """Correct a recorded payment — amount, channel, reference, note or the
    time it was paid. The `reason` is required and lands on the correction's
    audit row, so the money ledger never changes without a note."""

    payment = serializers.IntegerField(min_value=1)
    amount = serializers.DecimalField(required=False, max_digits=10, decimal_places=2, min_value=Decimal("0.01"))
    # A corrected row stays a real money channel — markers and house credit
    # aren't desk money, so they can't be re-written by hand.
    method = serializers.ChoiceField(
        choices=[m for m in BookingPayment.Method.choices if m[0] not in ("later", "voucher", "balance")],
        required=False,
    )
    reference = serializers.CharField(required=False, allow_blank=True, max_length=60)
    note = serializers.CharField(required=False, allow_blank=True, max_length=200)
    paid_at = serializers.DateTimeField(required=False, allow_null=True)
    # When the payment was recorded — a wrong stamp is corrected like the rest.
    created_at = serializers.DateTimeField(required=False)
    # A till session to file the payment into — the record stamp moves into its
    # window, the same thing a `created_at` correction does by hand.
    till = serializers.IntegerField(required=False, min_value=1)
    reason = serializers.CharField(max_length=200)

    def validate_reason(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Say why the payment is being corrected.")
        return value

    def validate(self, attrs):
        if not {"amount", "method", "reference", "note", "paid_at", "created_at", "till"} & set(attrs):
            raise serializers.ValidationError({"detail": "Nothing to correct — send a field to change."})
        return attrs


class PaymentVoidSerializer(serializers.Serializer):
    """Null a recorded payment — the `reason` is required and lands on the
    correction's audit row, so the money ledger never changes without a note."""

    payment = serializers.IntegerField(min_value=1)
    reason = serializers.CharField(max_length=200)

    def validate_reason(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Say why the payment is being nulled.")
        return value


class KraCodeWriteSerializer(serializers.Serializer):
    """Attach a KRA transaction code to a ledger record — `kind` names the
    table the transaction lives in (payment, deposit, expense, stock,
    drawing) and `record_id` the row inside it. A blank `code` clears the
    stored code; the view resolves the record and its branch."""

    kind = serializers.ChoiceField(choices=KraCode.Kind.choices)
    record_id = serializers.IntegerField(min_value=1)
    code = serializers.CharField(allow_blank=True, max_length=64)


class ConvertStaySerializer(serializers.Serializer):
    """Converting a live day rest into a checked-in stay — the desk keeps or
    swaps the `room`, `nights` prices the stay as that many days from the booked
    start, and `rate` is the agreed nightly rate (blank bills the room's listed
    price). `amount`/`method` collect the top-up in the same call when the new
    bill tops what's already paid; a `later` method leaves a pay-later marker."""

    room = serializers.PrimaryKeyRelatedField(queryset=Room.objects.all(), required=False, allow_null=True)
    nights = serializers.IntegerField(required=False, default=1, min_value=1, max_value=365)
    rate = serializers.DecimalField(required=False, allow_null=True, max_digits=10, decimal_places=2, min_value=Decimal("0"))
    amount = serializers.DecimalField(required=False, max_digits=10, decimal_places=2, min_value=Decimal("0"))
    method = serializers.ChoiceField(
        choices=[m for m in BookingPayment.Method.choices if m[0] not in ("voucher", "balance")],
        required=False
    )
    reference = serializers.CharField(required=False, allow_blank=True, max_length=60)
    # A split top-up — two legs, each its own channel, amount and code.
    payments = serializers.ListField(
        child=PaymentLegSerializer(), min_length=2, max_length=2, required=False
    )
    note = serializers.CharField(required=False, allow_blank=True, max_length=200)
    # When the money actually moved — blank means it was paid as it was recorded.
    paid_at = serializers.DateTimeField(required=False, allow_null=True)
    # The till session the top-up lands in — blank files it into the till open now.
    till = serializers.IntegerField(required=False, min_value=1)

    def validate(self, attrs):
        """Money named without a channel — or a channel without money — is a
        mistake, and a pay-later marker never carries an amount. A `payments`
        split replaces the single method/amount with two ready-made legs."""
        if attrs.get("payments") is not None:
            _reject_mixed_payment(attrs)
            return attrs
        method, amount = attrs.get("method"), attrs.get("amount")
        if method == "later":
            if amount:
                raise serializers.ValidationError({"amount": "A pay-later marker carries no amount."})
        elif method and not amount:
            raise serializers.ValidationError({"amount": "Enter the amount to collect."})
        elif amount and not method:
            raise serializers.ValidationError({"method": "Pick how the top-up comes in."})
        return attrs


class CheckinBookingSerializer(serializers.Serializer):
    """Checking in a reservation — money can be collected in the same call.
    `amount`/`method` record the payment (an open till is needed, like every
    payment); a `later` method leaves a pay-later marker; a blank body checks
    the guest in with the whole bill still due on arrival."""

    amount = serializers.DecimalField(required=False, max_digits=10, decimal_places=2, min_value=Decimal("0"))
    method = serializers.ChoiceField(
        choices=[m for m in BookingPayment.Method.choices if m[0] not in ("voucher", "balance")],
        required=False
    )
    reference = serializers.CharField(required=False, allow_blank=True, max_length=60)
    # A split payment — two legs, each its own channel, amount and code.
    payments = serializers.ListField(
        child=PaymentLegSerializer(), min_length=2, max_length=2, required=False
    )
    note = serializers.CharField(required=False, allow_blank=True, max_length=200)
    # When the money actually moved — blank means it was paid as it was recorded.
    paid_at = serializers.DateTimeField(required=False, allow_null=True)
    # The till session the payment lands in — blank files it into the till open now.
    till = serializers.IntegerField(required=False, min_value=1)

    def validate(self, attrs):
        """Money named without a channel — or a channel without money — is a
        mistake, and a pay-later marker never carries an amount. A `payments`
        split replaces the single method/amount with two ready-made legs."""
        if attrs.get("payments") is not None:
            _reject_mixed_payment(attrs)
            return attrs
        method, amount = attrs.get("method"), attrs.get("amount")
        if method == "later":
            if amount:
                raise serializers.ValidationError({"amount": "A pay-later marker carries no amount."})
        elif method and not amount:
            raise serializers.ValidationError({"amount": "Enter the amount collected."})
        elif amount and not method:
            raise serializers.ValidationError({"method": "Pick how the payment comes in."})
        return attrs


class AddPackageSerializer(serializers.Serializer):
    """Sell an extra package on a live booking — the catalogue name/price snapshot
    onto a BookingPackage row. `guest` is the same party-position key payments use,
    `quantity` sells several units at once (one row at qty × the catalogue price).
    Send `method` to collect the price in the same call; without it the package
    just goes on the bill."""

    package = serializers.PrimaryKeyRelatedField(queryset=ExtraPackage.objects.all())
    guest = serializers.IntegerField(required=False, default=0, min_value=0)
    quantity = serializers.IntegerField(required=False, default=1, min_value=1, max_value=50)
    method = serializers.ChoiceField(choices=MONEY_METHODS, required=False)
    reference = serializers.CharField(required=False, allow_blank=True, max_length=60)


class ClientProfileSerializer(serializers.Serializer):
    """A client profile edit — the guest fields live on their bookings, so the
    update fans out to every booking under the same client key. `status`
    suspends or reinstates the client for new bookings."""

    guest_name = serializers.CharField(required=False, max_length=120)
    guest_phone = serializers.CharField(required=False, max_length=20)
    guest_email = serializers.EmailField(required=False, allow_blank=True)
    guest_id_type = serializers.ChoiceField(choices=Booking.IdType.choices, required=False, allow_blank=True)
    guest_id_number = serializers.CharField(required=False, allow_blank=True, max_length=40)
    guest_nationality = serializers.CharField(required=False, allow_blank=True, max_length=60)
    guest_notes = serializers.CharField(required=False, allow_blank=True)
    status = serializers.ChoiceField(choices=["active", "suspended"], required=False)
    reason = serializers.CharField(required=False, allow_blank=True, max_length=160)

    def validate_guest_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("The guest's name is required.")
        return value

    def validate_guest_phone(self, value):
        value = _normalize_phone(value)
        if not _valid_phone(value):
            raise serializers.ValidationError("Enter a valid phone number.")
        return value

    def validate_guest_email(self, value):
        return value.strip().lower()

    def validate_guest_id_number(self, value):
        return value.strip()

    def validate_guest_nationality(self, value):
        return value.strip()

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError({"detail": "Nothing to change."})
        # An ID number without a document type defaults to a national ID.
        if attrs.get("guest_id_number") and "guest_id_type" not in attrs:
            attrs["guest_id_type"] = Booking.IdType.NATIONAL_ID
        return attrs


MAX_TICKET_FILES = 10
MAX_TICKET_FILE_BYTES = 10 * 1024 * 1024


class TicketAttachmentSerializer(serializers.ModelSerializer):
    url = serializers.SerializerMethodField()

    class Meta:
        model = TicketAttachment
        fields = ["id", "url", "name", "created_at"]
        read_only_fields = fields

    def get_url(self, obj):
        return obj.file.url if obj.file else None


class TicketItemSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=160)
    price = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0"))

    class Meta:
        model = TicketItem
        fields = ["id", "name", "price"]
        read_only_fields = ["id", "created_at"]

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Give the item a name.")
        return value


class TicketSerializer(serializers.ModelSerializer):
    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=False, allow_null=True, default=_UserBranchDefault()
    )
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    room = serializers.PrimaryKeyRelatedField(queryset=Room.objects.all(), required=False, allow_null=True)
    room_name = serializers.CharField(source="room.name", read_only=True, default=None)
    booking = serializers.PrimaryKeyRelatedField(queryset=Booking.objects.all(), required=False, allow_null=True)
    guest_name = serializers.CharField(source="booking.guest_name", read_only=True, default=None)
    category = serializers.ChoiceField(choices=Ticket.Category.choices, required=False)
    category_label = serializers.CharField(source="get_category_display", read_only=True)
    priority = serializers.ChoiceField(choices=Ticket.Priority.choices, required=False)
    priority_label = serializers.CharField(source="get_priority_display", read_only=True)
    status = serializers.ChoiceField(choices=Ticket.Status.choices, required=False)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    source = serializers.ChoiceField(choices=Ticket.Source.choices, required=False)
    source_label = serializers.CharField(source="get_source_display", read_only=True)
    reported_by_name = serializers.CharField(source="reported_by.get_full_name", read_only=True, default=None)
    assigned_to = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.filter(reception_of__isnull=True), required=False, allow_null=True
    )
    assigned_to_name = serializers.CharField(source="assigned_to.get_full_name", read_only=True, default=None)
    attachments = TicketAttachmentSerializer(many=True, read_only=True)
    # Write-only attachment management: `new_files` are uploads to add;
    # `remove_files` is comma-separated attachment ids to delete.
    new_files = serializers.ListField(
        child=serializers.FileField(), write_only=True, required=False, max_length=MAX_TICKET_FILES
    )
    remove_files = serializers.CharField(write_only=True, required=False, allow_blank=True)
    # Parts/materials used to resolve the ticket — send the full list to replace the old one.
    items = TicketItemSerializer(many=True, required=False)
    items_total = serializers.SerializerMethodField()

    class Meta:
        model = Ticket
        fields = [
            "id", "number", "branch", "branch_name", "title", "description",
            "category", "category_label", "priority", "priority_label", "status", "status_label",
            "room", "room_name", "location", "booking", "guest_name",
            "reported_by_name", "reporter_name", "source", "source_label",
            "assigned_to", "assigned_to_name", "assignee_name",
            "due", "supplier_name", "supplier_phone", "started_on",
            "hold_reason", "held_on", "labour_cost", "payment_ref",
            "reopen_reason", "reopened_on", "resolved_at",
            "items", "items_total", "attachments", "new_files", "remove_files", "created_at",
        ]
        read_only_fields = ["id", "number", "resolved_at", "created_at"]

    def get_items_total(self, obj):
        return sum((i.price for i in obj.items.all()), Decimal("0"))

    def to_representation(self, obj):
        # Hand-built read path — identical shape, a fraction of the CPU.
        return _ticket_dict(obj)

    def to_internal_value(self, data):
        # Multipart submissions can't nest objects — `items` arrives as a JSON string.
        if isinstance(data.get("items"), str):
            data = data.copy()
            try:
                data["items"] = json.loads(data["items"])
            except ValueError:
                raise serializers.ValidationError({"items": "Send a list of {name, price} objects."})
        return super().to_internal_value(data)

    def validate_title(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Give the ticket a title.")
        return value

    def validate_location(self, value):
        return value.strip()

    def validate_reporter_name(self, value):
        return value.strip()

    def validate_assignee_name(self, value):
        return value.strip()

    def validate_supplier_name(self, value):
        return value.strip()

    def validate_supplier_phone(self, value):
        return value.strip()

    def validate_hold_reason(self, value):
        return value.strip()

    def validate_payment_ref(self, value):
        return value.strip()

    def validate_reopen_reason(self, value):
        return value.strip()

    def _remove_ids(self, raw):
        ids = set()
        for part in (raw or "").split(","):
            part = part.strip()
            if part.isdigit():
                ids.add(int(part))
            elif part:
                raise serializers.ValidationError({"remove_files": "Send comma-separated attachment ids."})
        return ids

    def validate(self, attrs):
        user_branch = self.context.get("user_branch")
        if self.instance:
            branch = self.instance.branch if user_branch else (attrs.get("branch") or self.instance.branch)
        else:
            branch = user_branch or attrs.get("branch")

        room = attrs.get("room", getattr(self.instance, "room", None))
        if room and branch and room.branch_id != branch.id:
            raise serializers.ValidationError({"room": "That room doesn't belong to this branch."})
        booking = attrs.get("booking", getattr(self.instance, "booking", None))
        if booking and branch and booking.branch_id != branch.id:
            raise serializers.ValidationError({"booking": "That booking doesn't belong to this branch."})

        # Handing the ticket to someone — a staff member or an external contractor —
        # is restricted to the branch manager and receptionist (and Admin/IT Support).
        request = self.context["request"]
        if ("assigned_to" in attrs or "assignee_name" in attrs) and request.user.role not in TICKET_ASSIGN_ROLES:
            raise serializers.ValidationError(
                {"assigned_to": "Only the branch manager or receptionist can allocate a ticket."}
            )
        assigned_to = attrs.get("assigned_to", getattr(self.instance, "assigned_to", None))
        if assigned_to and not assigned_to.can_sign_in:
            raise serializers.ValidationError({"assigned_to": "That staff account isn't active."})
        if assigned_to and branch and assigned_to.branch_id and assigned_to.branch_id != branch.id:
            raise serializers.ValidationError({"assigned_to": "That employee doesn't work at this branch."})
        assignee_name = attrs.get("assignee_name", getattr(self.instance, "assignee_name", ""))
        if assigned_to and assignee_name:
            raise serializers.ValidationError({"assignee_name": "Assign to a staff member or a contractor, not both."})

        new_files = attrs.get("new_files") or []
        for f in new_files:
            if f.size > MAX_TICKET_FILE_BYTES:
                raise serializers.ValidationError({"new_files": "Each attachment must be smaller than 10 MB."})
        removes = self._remove_ids(attrs.get("remove_files", ""))
        if removes:
            owned = set(self.instance.attachments.filter(id__in=removes).values_list("id", flat=True)) if self.instance else set()
            if owned != removes:
                raise serializers.ValidationError({"remove_files": "One of those files doesn't belong to this ticket."})
        keep = (self.instance.attachments.count() - len(removes)) if self.instance else 0
        if keep + len(new_files) > MAX_TICKET_FILES:
            raise serializers.ValidationError({"new_files": f"A ticket can have at most {MAX_TICKET_FILES} attachments."})

        # Handing a new ticket straight to someone marks it Assigned, unless a status was sent.
        if self.instance is None and (assigned_to or attrs.get("assignee_name")):
            attrs.setdefault("status", Ticket.Status.ASSIGNED)
        return attrs

    def _save_items(self, ticket, items):
        """`None` leaves the rows alone; a list replaces them all."""
        if items is None:
            return
        ticket.items.all().delete()
        for item in items:
            TicketItem.objects.create(ticket=ticket, **item)

    def create(self, validated_data):
        files = validated_data.pop("new_files", [])
        items = validated_data.pop("items", None)
        validated_data.pop("remove_files", "")
        ticket = Ticket.objects.create(**validated_data)
        if ticket.status in Ticket.DONE_STATUSES:
            ticket.resolved_at = timezone.now()
            ticket.save(update_fields=["resolved_at"])
        self._save_items(ticket, items)
        for f in files:
            TicketAttachment.objects.create(ticket=ticket, file=f, name=getattr(f, "name", "")[:160])
        return ticket

    def update(self, instance, validated_data):
        files = validated_data.pop("new_files", [])
        items = validated_data.pop("items", None)
        removes = self._remove_ids(validated_data.pop("remove_files", ""))
        was_done = instance.status in Ticket.DONE_STATUSES
        for key, value in validated_data.items():
            setattr(instance, key, value)
        now_done = instance.status in Ticket.DONE_STATUSES
        if now_done and not was_done:
            instance.resolved_at = timezone.now()
        elif was_done and not now_done:
            instance.resolved_at = None
        instance.save()
        self._save_items(instance, items)
        for a in instance.attachments.filter(id__in=removes):
            a.delete()
        for f in files:
            TicketAttachment.objects.create(ticket=instance, file=f, name=getattr(f, "name", "")[:160])
        _clear_prefetch(instance)
        return instance


class ExpenseSerializer(serializers.ModelSerializer):
    """A branch expense — category, name, amount, who it was given to and its
    payment status. Branch staff record these from Accounts → Register expenses."""

    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=False, allow_null=True, default=_UserBranchDefault()
    )
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    session = serializers.PrimaryKeyRelatedField(read_only=True)
    category = serializers.ChoiceField(choices=Expense.Category.choices, required=False)
    category_label = serializers.CharField(source="get_category_display", read_only=True)
    method = serializers.ChoiceField(choices=Expense.Method.choices, required=False, allow_null=True)
    method_label = serializers.CharField(source="get_method_display", read_only=True, default=None)
    referral = serializers.PrimaryKeyRelatedField(read_only=True)
    payment_status = serializers.ChoiceField(choices=Expense.PaymentStatus.choices, required=False)
    payment_status_label = serializers.CharField(source="get_payment_status_display", read_only=True)
    created_by_name = serializers.CharField(source="created_by.get_full_name", read_only=True, default=None)

    class Meta:
        model = Expense
        fields = [
            "id", "branch", "branch_name", "session", "category", "category_label",
            "name", "amount", "method", "method_label", "referral", "supplier_name", "supplier_phone",
            "payment_status", "payment_status_label",
            "created_by", "created_by_name", "created_at",
        ]
        read_only_fields = ["id", "referral", "created_by", "created_at"]

    def to_representation(self, obj):
        # Hand-built read path — identical shape, a fraction of the CPU.
        return _expense_dict(obj)

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Give the expense a name.")
        return value

    def validate_amount(self, value):
        if value <= 0:
            raise serializers.ValidationError("The amount must be more than zero.")
        return value

    def validate_supplier_name(self, value):
        return value.strip()

    def validate_supplier_phone(self, value):
        value = _normalize_phone(value)
        if value and not _valid_phone(value):
            raise serializers.ValidationError("Enter a valid phone number.")
        return value


class SupplierSerializer(serializers.ModelSerializer):
    """A supplier/payee for autocomplete — registered automatically by expense
    and stock-purchase records."""

    class Meta:
        model = Supplier
        fields = ["id", "name", "phone"]


class StockPurchaseSerializer(serializers.ModelSerializer):
    """A stock purchase from an outside supplier — supplier contact, the supplied
    item, its buying price and the payment status."""

    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=False, allow_null=True, default=_UserBranchDefault()
    )
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    session = serializers.PrimaryKeyRelatedField(read_only=True)
    payment_status = serializers.ChoiceField(choices=StockPurchase.PaymentStatus.choices, required=False)
    payment_status_label = serializers.CharField(source="get_payment_status_display", read_only=True)
    total = serializers.SerializerMethodField()
    created_by_name = serializers.CharField(source="created_by.get_full_name", read_only=True, default=None)

    class Meta:
        model = StockPurchase
        fields = [
            "id", "branch", "branch_name", "session", "supplier_name", "supplier_phone",
            "item", "quantity", "unit_price", "total",
            "payment_status", "payment_status_label",
            "created_by", "created_by_name", "created_at",
        ]
        read_only_fields = ["id", "created_by", "created_at"]

    def get_total(self, obj):
        return str(obj.unit_price * obj.quantity)

    def to_representation(self, obj):
        # Hand-built read path — identical shape, a fraction of the CPU.
        return _stock_purchase_dict(obj)

    def validate_supplier_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Give the supplier's name.")
        return value

    def validate_supplier_phone(self, value):
        value = _normalize_phone(value)
        if value and not _valid_phone(value):
            raise serializers.ValidationError("Enter a valid phone number.")
        return value

    def validate_item(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Name the supplied item.")
        return value

    def validate_quantity(self, value):
        if not 1 <= value <= 100000:
            raise serializers.ValidationError("Quantity must be at least 1.")
        return value

    def validate_unit_price(self, value):
        if value < 0:
            raise serializers.ValidationError("The buying price can't be negative.")
        return value


class TillDrawingSerializer(serializers.ModelSerializer):
    """Money taken out of the till — amount, reason and who it went to."""

    created_by_name = serializers.CharField(source="created_by.get_full_name", read_only=True, default=None)

    class Meta:
        model = TillDrawing
        fields = ["id", "method", "amount", "reason", "given_to", "created_by", "created_by_name", "created_at"]
        read_only_fields = ["id", "created_at"]

    def validate_amount(self, value):
        if value <= 0:
            raise serializers.ValidationError("The amount must be more than zero.")
        return value

    def validate_reason(self, value):
        return value.strip()

    def validate_given_to(self, value):
        return value.strip()


class TillSpendSerializer(serializers.Serializer):
    """Spend that left through a till session — an expense or payout with its
    channel (blank means it drew from the cash drawer), or a paid stock buy.
    Shared shape so expenses and stock purchases can list in one ledger."""

    id = serializers.IntegerField()
    name = serializers.SerializerMethodField()
    amount = serializers.SerializerMethodField()
    kind = serializers.SerializerMethodField()
    method = serializers.SerializerMethodField()
    method_label = serializers.SerializerMethodField()
    supplier_name = serializers.CharField()
    created_by_name = serializers.SerializerMethodField()
    created_at = serializers.DateTimeField()

    def get_name(self, obj):
        return f"{obj.item} × {obj.quantity}" if isinstance(obj, StockPurchase) else obj.name

    def get_amount(self, obj):
        return obj.unit_price * obj.quantity if isinstance(obj, StockPurchase) else obj.amount

    def get_kind(self, obj):
        return "Stock purchase" if isinstance(obj, StockPurchase) else obj.get_category_display()

    def get_method(self, obj):
        # Stock buys always draw from the cash drawer — no channel recorded.
        return getattr(obj, "method", None) or Expense.Method.CASH

    def get_method_label(self, obj):
        return dict(Expense.Method.choices).get(self.get_method(obj))

    def get_created_by_name(self, obj):
        return obj.created_by.get_full_name() if obj.created_by else None


class TillSessionSerializer(serializers.ModelSerializer):
    """A till session with its report computed: payments taken per channel in
    the session window, drawings and paid spending out, expected channel
    totals and the over/short against each counted close."""

    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=False, allow_null=True, default=_UserBranchDefault()
    )
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    status = serializers.SerializerMethodField()
    opened_by = serializers.PrimaryKeyRelatedField(read_only=True)
    opened_by_name = serializers.CharField(source="opened_by.get_full_name", read_only=True, default=None)
    closed_by_name = serializers.CharField(source="closed_by.get_full_name", read_only=True, default=None)
    drawings = TillDrawingSerializer(many=True, read_only=True)
    spend = serializers.SerializerMethodField()
    drawings_total = serializers.SerializerMethodField()
    drawings_cash = serializers.SerializerMethodField()
    drawings_mpesa = serializers.SerializerMethodField()
    drawings_card = serializers.SerializerMethodField()
    expenses_total = serializers.SerializerMethodField()
    expenses_cash = serializers.SerializerMethodField()
    expenses_mpesa = serializers.SerializerMethodField()
    expenses_card = serializers.SerializerMethodField()
    stock_out = serializers.SerializerMethodField()
    cash_in = serializers.SerializerMethodField()
    cash_in_count = serializers.SerializerMethodField()
    mpesa_in = serializers.SerializerMethodField()
    mpesa_in_count = serializers.SerializerMethodField()
    card_in = serializers.SerializerMethodField()
    card_in_count = serializers.SerializerMethodField()
    advance_in = serializers.SerializerMethodField()
    credit_due = serializers.SerializerMethodField()
    credit_paid = serializers.SerializerMethodField()
    credit_paid_cash = serializers.SerializerMethodField()
    credit_paid_mpesa = serializers.SerializerMethodField()
    credit_paid_card = serializers.SerializerMethodField()
    kiosk_in = serializers.SerializerMethodField()
    expected = serializers.SerializerMethodField()
    expected_mpesa = serializers.SerializerMethodField()
    expected_card = serializers.SerializerMethodField()
    over_short = serializers.SerializerMethodField()
    over_short_mpesa = serializers.SerializerMethodField()
    over_short_card = serializers.SerializerMethodField()
    deletable = serializers.SerializerMethodField()

    class Meta:
        model = TillSession
        fields = [
            "id", "branch", "branch_name", "status",
            "opened_by", "opened_by_name", "opened_at", "opening_float", "opening_mpesa", "opening_card", "note",
            "closed_by_name", "closed_at", "closing_count", "closing_mpesa", "closing_card", "closing_note",
            "drawings", "spend", "drawings_total", "drawings_cash", "drawings_mpesa", "drawings_card",
            "expenses_total", "expenses_cash", "expenses_mpesa", "expenses_card", "stock_out",
            "cash_in", "cash_in_count", "mpesa_in", "mpesa_in_count", "card_in", "card_in_count",
            "advance_in", "credit_due", "credit_paid",
            "credit_paid_cash", "credit_paid_mpesa", "credit_paid_card", "kiosk_in",
            "expected", "expected_mpesa", "expected_card",
            "over_short", "over_short_mpesa", "over_short_card", "deletable",
        ]
        read_only_fields = ["id", "opened_at", "closed_at"]

    def _payments(self, obj, method):
        """Booking payments of one method received inside the session window —
        each channel's balance only sees its own payments (bank/other don't
        flow through the till). A branch counting withdrawals as cash sees
        them inside the cash channel instead. Nulled payments count as no
        money. Refunds file as negative payment rows — handed back outside
        the desk till — so they never count in `*_in`."""
        end = obj.closed_at or timezone.now()
        methods = [method]
        if method == BookingPayment.Method.CASH and _withdrawal_as_cash(obj.branch):
            methods.append(BookingPayment.Method.WITHDRAWAL)
        return BookingPayment.objects.filter(
            booking__branch=obj.branch,
            method__in=methods,
            voided_at__isnull=True,
            amount__gte=0,
            created_at__gte=obj.opened_at,
            created_at__lt=end,
        )

    def get_status(self, obj):
        return "closed" if obj.closed_at else "open"

    def get_deletable(self, obj):
        """Whether the session saw no business and may be removed. The list's
        bucketing pass sets `_deletable` in bulk; anywhere else it's checked
        on the spot."""
        cached = getattr(obj, "_deletable", None)
        return cached if cached is not None else not obj.has_activity()

    def get_drawings_total(self, obj):
        return str(sum((d.amount for d in obj.drawings.all()), Decimal(0)))

    def _drawings_channel(self, obj, method):
        return sum((d.amount for d in obj.drawings.all() if d.method == method), Decimal(0))

    def get_drawings_cash(self, obj):
        return str(self._drawings_channel(obj, TillDrawing.Method.CASH))

    def get_drawings_mpesa(self, obj):
        return str(self._drawings_channel(obj, TillDrawing.Method.MPESA))

    def get_drawings_card(self, obj):
        return str(self._drawings_channel(obj, TillDrawing.Method.VISA))

    def _paid_expenses(self, obj):
        """Paid expenses registered inside this session — pending bills haven't
        left the drawer yet, so only the paid rows count against the till."""
        return [e for e in obj.expenses.all() if e.payment_status == Expense.PaymentStatus.PAID]

    def _expenses_channel(self, obj, *methods):
        """Paid expenses that left through one channel — an expense with no
        channel recorded was drawn from the cash drawer; bank/other payouts
        never passed through the till at all."""
        return sum(
            (e.amount for e in self._paid_expenses(obj) if e.method in methods),
            Decimal(0),
        )

    def get_expenses_cash(self, obj):
        return str(self._expenses_channel(obj, None, Expense.Method.CASH))

    def get_expenses_mpesa(self, obj):
        return str(self._expenses_channel(obj, Expense.Method.MPESA))

    def get_expenses_card(self, obj):
        return str(self._expenses_channel(obj, Expense.Method.VISA))

    def get_expenses_total(self, obj):
        """Only spend that left through a till channel — bank/other payouts
        never touched the drawer or the mobile/card floats."""
        return str(
            self._expenses_channel(obj, None, Expense.Method.CASH)
            + self._expenses_channel(obj, Expense.Method.MPESA)
            + self._expenses_channel(obj, Expense.Method.VISA)
        )

    def get_stock_out(self, obj):
        """Paid stock buys draw from the cash drawer — no channel is recorded."""
        return str(sum(
            (p.unit_price * p.quantity for p in obj.stock_purchases.all()
             if p.payment_status == StockPurchase.PaymentStatus.PAID),
            Decimal(0),
        ))

    def _spend_rows(self, obj):
        """Everything paid out of the till — expenses, payouts and stock buys,
        oldest first. Only till-channel spend lists (bank/other payouts went
        around the till, so they don't appear)."""
        rows = [
            e for e in self._paid_expenses(obj)
            if e.method in (None, Expense.Method.CASH, Expense.Method.MPESA, Expense.Method.VISA)
        ] + [
            p for p in obj.stock_purchases.all()
            if p.payment_status == StockPurchase.PaymentStatus.PAID
        ]
        rows.sort(key=lambda r: r.created_at)
        return rows

    def get_spend(self, obj):
        return [_spend_dict(r) for r in self._spend_rows(obj)]

    def _channel_total(self, obj, channel, method):
        """One channel's payments-in total. The list queryset annotates the
        `_cash_in`/`_mpesa_in`/`_card_in` subqueries — instances built outside
        it (open/close responses) fall back to asking the DB."""
        attr = f"_{channel}_in"
        if hasattr(obj, attr):
            return Decimal(getattr(obj, attr))
        return self._payments(obj, method).aggregate(s=Sum("amount"))["s"] or Decimal(0)

    def _channel_count(self, obj, channel, method):
        attr = f"_{channel}_in_count"
        if hasattr(obj, attr):
            return int(getattr(obj, attr))
        return self._payments(obj, method).count()

    def get_cash_in(self, obj):
        return str(self._channel_total(obj, "cash", BookingPayment.Method.CASH))

    def get_cash_in_count(self, obj):
        return self._channel_count(obj, "cash", BookingPayment.Method.CASH)

    def get_mpesa_in(self, obj):
        return str(self._channel_total(obj, "mpesa", BookingPayment.Method.MPESA))

    def get_mpesa_in_count(self, obj):
        return self._channel_count(obj, "mpesa", BookingPayment.Method.MPESA)

    def get_card_in(self, obj):
        return str(self._channel_total(obj, "card", BookingPayment.Method.VISA))

    def get_card_in_count(self, obj):
        return self._channel_count(obj, "card", BookingPayment.Method.VISA)

    def get_advance_in(self, obj):
        """Advance money collected inside the session — prepayment-flagged
        payments plus legacy deposits recorded in the window. A memo column:
        the money already sits inside the channel totals."""
        if hasattr(obj, "_advance_in"):
            return str(Decimal(obj._advance_in))
        end = obj.closed_at or timezone.now()
        prepaid = BookingPayment.objects.filter(
            booking__branch=obj.branch, prepayment=True, voided_at__isnull=True,
            created_at__gte=obj.opened_at, created_at__lt=end,
        ).aggregate(s=Sum("amount"))["s"] or Decimal(0)
        dep = Booking.objects.filter(
            branch=obj.branch, deposit__gt=0,
            created_at__gte=obj.opened_at, created_at__lt=end,
        ).aggregate(s=Sum("deposit"))["s"] or Decimal(0)
        return str(prepaid + dep)

    def _credit_bookings(self, obj):
        """Stays the session checked out — a `credit` status means the guest
        left still owing; their `due` is the client credit the session never
        collected. A balance settled since flips back to completed and drops
        off, like the credit report."""
        end = obj.closed_at or timezone.now()
        return (
            Booking.objects.filter(
                branch=obj.branch, status=Booking.Status.CREDIT,
                actual_end__gte=obj.opened_at, actual_end__lt=end,
            )
            .select_related("room")
            .prefetch_related("payments", "extra_packages", "companions__room")
        )

    def get_credit_due(self, obj):
        if hasattr(obj, "_credit_due"):
            return str(Decimal(obj._credit_due))
        return str(sum((b.due_total for b in self._credit_bookings(obj)), Decimal(0)))

    def _credit_paid(self, obj):
        """Credit balances settled inside the session — money recorded after
        the stay's checkout. A completed stay takes no payments, so a payment
        stamped past `actual_end` was paying off a credit. The money already
        sits inside the channel totals — a memo column like advances."""
        if hasattr(obj, "_credit_paid"):
            return Decimal(obj._credit_paid)
        end = obj.closed_at or timezone.now()
        return sum(
            (
                amount
                for amount, paid_at, created, actual_end in BookingPayment.objects.filter(
                    booking__branch=obj.branch, voided_at__isnull=True,
                    booking__actual_end__isnull=False,
                    created_at__gte=obj.opened_at, created_at__lt=end,
                ).values_list("amount", "paid_at", "created_at", "booking__actual_end")
                if amount >= 0 and (paid_at or created) > actual_end
            ),
            Decimal(0),
        )

    def get_credit_paid(self, obj):
        return str(self._credit_paid(obj))

    def _credit_paid_channel(self, obj, channel, method):
        """The slice of `credit_paid` that arrived through one till channel —
        the credit-settling legs inside that channel's `*_in` total. The list
        pass buckets it in bulk; elsewhere it's computed on the spot."""
        attr = f"_{channel}_credit_paid"
        if hasattr(obj, attr):
            return Decimal(getattr(obj, attr))
        return sum(
            (
                amount
                for amount, paid_at, created, actual_end in self._payments(obj, method).filter(
                    booking__actual_end__isnull=False,
                ).values_list("amount", "paid_at", "created_at", "booking__actual_end")
                if (paid_at or created) > actual_end
            ),
            Decimal(0),
        )

    def get_credit_paid_cash(self, obj):
        return str(self._credit_paid_channel(obj, "cash", BookingPayment.Method.CASH))

    def get_credit_paid_mpesa(self, obj):
        return str(self._credit_paid_channel(obj, "mpesa", BookingPayment.Method.MPESA))

    def get_credit_paid_card(self, obj):
        return str(self._credit_paid_channel(obj, "card", BookingPayment.Method.VISA))

    def get_kiosk_in(self, obj):
        """Kiosk sales taken inside the session window — its takings are held
        at the kiosk and never pass through the till channels."""
        if hasattr(obj, "_kiosk_in"):
            return str(Decimal(obj._kiosk_in))
        end = obj.closed_at or timezone.now()
        return str(KioskReceipt.objects.filter(
            branch=obj.branch,
            created_at__gte=obj.opened_at, created_at__lt=end,
        ).aggregate(s=Sum("total"))["s"] or Decimal(0))

    def _expected(self, obj):
        """The drawer only holds cash — M-Pesa/card spending doesn't touch it.
        Channel-less expenses and paid stock buys all drew from the drawer."""
        return (obj.opening_float + self._channel_total(obj, "cash", BookingPayment.Method.CASH)
                - Decimal(self.get_drawings_cash(obj))
                - Decimal(self.get_expenses_cash(obj)) - Decimal(self.get_stock_out(obj)))

    def _expected_mpesa(self, obj):
        return (obj.opening_mpesa + self._channel_total(obj, "mpesa", BookingPayment.Method.MPESA)
                - Decimal(self.get_drawings_mpesa(obj)) - Decimal(self.get_expenses_mpesa(obj)))

    def _expected_card(self, obj):
        return (obj.opening_card + self._channel_total(obj, "card", BookingPayment.Method.VISA)
                - Decimal(self.get_drawings_card(obj)) - Decimal(self.get_expenses_card(obj)))

    def get_expected(self, obj):
        return str(self._expected(obj))

    def get_expected_mpesa(self, obj):
        return str(self._expected_mpesa(obj))

    def get_expected_card(self, obj):
        return str(self._expected_card(obj))

    @staticmethod
    def _diff(counted, expected):
        """Counted minus expected — positive is over, negative is short."""
        if counted is None:
            return None
        return str(counted - expected)

    def get_over_short(self, obj):
        if obj.closed_at is None:
            return None
        return self._diff(obj.closing_count, self._expected(obj))

    def get_over_short_mpesa(self, obj):
        if obj.closed_at is None:
            return None
        return self._diff(obj.closing_mpesa, self._expected_mpesa(obj))

    def get_over_short_card(self, obj):
        if obj.closed_at is None:
            return None
        return self._diff(obj.closing_card, self._expected_card(obj))

    def to_representation(self, obj):
        # Hand-built read path — identical shape, a fraction of the CPU.
        return {
            "id": obj.pk, "branch": obj.branch_id,
            "branch_name": obj.branch.name if obj.branch_id else None,
            "status": self.get_status(obj),
            "opened_by": obj.opened_by_id,
            "opened_by_name": obj.opened_by.get_full_name() if obj.opened_by_id else None,
            "opened_at": _iso(obj.opened_at),
            "opening_float": _dec(obj.opening_float),
            "opening_mpesa": _dec(obj.opening_mpesa),
            "opening_card": _dec(obj.opening_card),
            "note": obj.note,
            "closed_by_name": obj.closed_by.get_full_name() if obj.closed_by_id else None,
            "closed_at": _iso(obj.closed_at),
            "closing_count": _dec(obj.closing_count),
            "closing_mpesa": _dec(obj.closing_mpesa),
            "closing_card": _dec(obj.closing_card),
            "closing_note": obj.closing_note,
            "drawings": [_drawing_dict(d) for d in obj.drawings.all()],
            "spend": [_spend_dict(r) for r in self._spend_rows(obj)],
            "drawings_total": self.get_drawings_total(obj),
            "drawings_cash": self.get_drawings_cash(obj),
            "drawings_mpesa": self.get_drawings_mpesa(obj),
            "drawings_card": self.get_drawings_card(obj),
            "expenses_total": self.get_expenses_total(obj),
            "expenses_cash": self.get_expenses_cash(obj),
            "expenses_mpesa": self.get_expenses_mpesa(obj),
            "expenses_card": self.get_expenses_card(obj),
            "stock_out": self.get_stock_out(obj),
            "cash_in": self.get_cash_in(obj),
            "cash_in_count": self.get_cash_in_count(obj),
            "mpesa_in": self.get_mpesa_in(obj),
            "mpesa_in_count": self.get_mpesa_in_count(obj),
            "card_in": self.get_card_in(obj),
            "card_in_count": self.get_card_in_count(obj),
            "advance_in": self.get_advance_in(obj),
            "credit_due": self.get_credit_due(obj),
            "credit_paid": self.get_credit_paid(obj),
            "credit_paid_cash": self.get_credit_paid_cash(obj),
            "credit_paid_mpesa": self.get_credit_paid_mpesa(obj),
            "credit_paid_card": self.get_credit_paid_card(obj),
            "kiosk_in": self.get_kiosk_in(obj),
            "expected": self.get_expected(obj),
            "expected_mpesa": self.get_expected_mpesa(obj),
            "expected_card": self.get_expected_card(obj),
            "over_short": self.get_over_short(obj),
            "over_short_mpesa": self.get_over_short_mpesa(obj),
            "over_short_card": self.get_over_short_card(obj),
            "deletable": self.get_deletable(obj),
        }

    def validate_opening_float(self, value):
        if value < 0:
            raise serializers.ValidationError("The opening float can't be negative.")
        return value

    def validate_opening_mpesa(self, value):
        if value < 0:
            raise serializers.ValidationError("The opening M-Pesa can't be negative.")
        return value

    def validate_opening_card(self, value):
        if value < 0:
            raise serializers.ValidationError("The opening credit card can't be negative.")
        return value

    def validate_note(self, value):
        return value.strip()

    def validate_closing_count(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("The counted cash can't be negative.")
        return value

    def validate_closing_mpesa(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("The counted M-Pesa can't be negative.")
        return value

    def validate_closing_card(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("The counted card can't be negative.")
        return value

    def validate_closing_note(self, value):
        return value.strip()


class TillCloseSerializer(serializers.Serializer):
    """Body of the close-till action — each channel's counted total."""

    closing_count = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0"))
    closing_mpesa = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0"), required=False, allow_null=True)
    closing_card = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=Decimal("0"), required=False, allow_null=True)
    closing_note = serializers.CharField(max_length=200, required=False, allow_blank=True)

    def validate_closing_note(self, value):
        return value.strip()


class KioskItemSerializer(serializers.ModelSerializer):
    # Branch roles never send a branch — the default fills in their own and the viewset enforces it.
    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=False, allow_null=True, default=_UserBranchDefault()
    )
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    category = serializers.ChoiceField(choices=KioskItem.Category.choices, required=False)
    category_label = serializers.CharField(source="get_category_display", read_only=True)
    image = serializers.ImageField(required=False, allow_null=True)
    created_by_name = serializers.CharField(source="created_by.get_full_name", read_only=True, default=None)

    class Meta:
        model = KioskItem
        fields = [
            "id", "branch", "branch_name", "category", "category_label",
            "name", "price", "image", "quantity", "created_by_name", "created_at",
        ]
        # `quantity` is read-only — stock only changes through KioskMovement.
        read_only_fields = ["id", "quantity", "created_at"]
        validators = []

    def validate_name(self, value):
        return value.strip()

    def validate_price(self, value):
        if value < 0:
            raise serializers.ValidationError("The price can't be negative.")
        return value

    def validate_image(self, value):
        if value and value.size > MAX_PHOTO_BYTES:
            raise serializers.ValidationError("The picture must be smaller than 3 MB.")
        return value

    def validate(self, attrs):
        name = (attrs.get("name") or getattr(self.instance, "name", "")).strip()
        branch = attrs.get("branch") or self.context.get("user_branch") or getattr(self.instance, "branch", None)
        if name and branch:
            qs = KioskItem.objects.filter(branch=branch, name__iexact=name)
            if self.instance:
                qs = qs.exclude(pk=self.instance.pk)
            if qs.exists():
                raise serializers.ValidationError({"name": "An item with this name already exists at this branch."})
        return attrs

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["image"] = instance.image.url if instance.image else None
        return data


class KioskMovementSerializer(serializers.ModelSerializer):
    item_name = serializers.CharField(source="item.name", read_only=True)
    kind_label = serializers.CharField(source="get_kind_display", read_only=True)
    reason_label = serializers.CharField(source="get_reason_display", read_only=True)
    receipt_number = serializers.CharField(source="receipt.number", read_only=True, default=None)
    purchase_number = serializers.CharField(source="purchase.number", read_only=True, default=None)
    created_by_name = serializers.CharField(source="created_by.get_full_name", read_only=True, default=None)

    class Meta:
        model = KioskMovement
        fields = [
            "id", "item", "item_name", "kind", "kind_label", "reason", "reason_label",
            "quantity", "unit_price", "amount", "receipt", "receipt_number",
            "purchase", "purchase_number", "balance_after", "note", "created_by", "created_by_name", "created_at",
        ]
        read_only_fields = fields


class KioskMoveSerializer(serializers.Serializer):
    """Body of a manual stock adjustment — restocks and non-sale stock outs.
    Sales go through the receipt endpoint so every sale issues a receipt."""

    item = serializers.PrimaryKeyRelatedField(queryset=KioskItem.objects.all())
    kind = serializers.ChoiceField(choices=KioskMovement.Kind.choices)
    reason = serializers.ChoiceField(choices=KioskMovement.Reason.choices)
    quantity = serializers.IntegerField(min_value=1)
    note = serializers.CharField(max_length=200, required=False, allow_blank=True)

    def validate(self, attrs):
        kind, reason = attrs["kind"], attrs["reason"]
        ins = {
            KioskMovement.Reason.RESTOCK, KioskMovement.Reason.RETURN,
            KioskMovement.Reason.CORRECTION, KioskMovement.Reason.OTHER,
        }
        outs = {
            KioskMovement.Reason.DAMAGE, KioskMovement.Reason.CORRECTION,
            KioskMovement.Reason.OTHER,
        }
        if kind == KioskMovement.Kind.IN and reason not in ins:
            raise serializers.ValidationError({"reason": "Stock in is a restock, return, correction or other."})
        if kind == KioskMovement.Kind.OUT:
            if reason == KioskMovement.Reason.SALE:
                raise serializers.ValidationError({"reason": "Sales are recorded as a receipt — use the sale form."})
            if reason not in outs:
                raise serializers.ValidationError({"reason": "Stock out is a damage, correction or other."})
        return attrs


class KioskSaleLineSerializer(serializers.Serializer):
    item = serializers.PrimaryKeyRelatedField(queryset=KioskItem.objects.all())
    quantity = serializers.IntegerField(min_value=1)


class KioskReceiptSerializer(serializers.ModelSerializer):
    # Branch roles never send a branch — the default fills in their own and the viewset enforces it.
    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=False, allow_null=True, default=_UserBranchDefault()
    )
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    method = serializers.ChoiceField(choices=KioskReceipt.Method.choices, required=False)
    method_label = serializers.CharField(source="get_method_display", read_only=True)
    total = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    lines = KioskMovementSerializer(many=True, read_only=True)
    sale_lines = serializers.ListField(child=KioskSaleLineSerializer(), write_only=True)
    # The selling screen asks the staff member serving to key in their 6-digit
    # code — the receipt is then attributed to them, not whoever holds the
    # session. Blank keeps the caller as the seller (the dialogs don't ask).
    staff_code = serializers.CharField(write_only=True, required=False, allow_blank=True, validators=[six_digit_code])
    created_by_name = serializers.CharField(source="created_by.get_full_name", read_only=True, default=None)

    class Meta:
        model = KioskReceipt
        fields = [
            "id", "number", "branch", "branch_name", "method", "method_label",
            "total", "note", "lines", "sale_lines", "staff_code", "created_by", "created_by_name", "created_at",
        ]
        read_only_fields = ["id", "number", "created_at"]

    def validate(self, attrs):
        code = (attrs.pop("staff_code", "") or "").strip()
        attrs["approver"] = _approve_desk_activity(
            self.context["request"].user, code, attrs.get("branch"), roles=KIOSK_SELL_ROLES
        )
        return attrs

    def validate_sale_lines(self, value):
        if not value:
            raise serializers.ValidationError("Add at least one item to the sale.")
        seen = set()
        for line in value:
            pk = line["item"].pk
            if pk in seen:
                raise serializers.ValidationError(
                    f"{line['item'].name} is listed more than once — combine the quantities."
                )
            seen.add(pk)
        return value

    def create(self, validated_data):
        lines = validated_data.pop("sale_lines")
        request = self.context["request"]
        # A staff code approving the sale files it under that staff member.
        seller = validated_data.get("approver") or request.user
        with transaction.atomic():
            receipt = KioskReceipt.objects.create(
                branch=validated_data["branch"], method=validated_data.get("method", KioskReceipt.Method.CASH),
                note=validated_data.get("note", ""), created_by=seller, total=0,
            )
            # Lock the item rows in a stable order, then check stock inside the
            # lock so two sales can't race past each other's availability check.
            locked = {
                i.pk: i
                for i in KioskItem.objects.select_for_update().filter(pk__in=[l["item"].pk for l in lines])
            }
            total = Decimal(0)
            movements = []
            for line in lines:
                item = locked.get(line["item"].pk)
                qty = line["quantity"]
                if item is None or item.branch_id != receipt.branch_id:
                    raise serializers.ValidationError({"sale_lines": "One of the items doesn't belong to this branch."})
                if item.quantity < qty:
                    raise serializers.ValidationError(
                        {"sale_lines": f"Only {item.quantity} of {item.name} in stock — the sale needs {qty}."}
                    )
                item.quantity -= qty
                item.save(update_fields=["quantity", "updated_at"])
                amount = item.price * qty
                movements.append(KioskMovement(
                    item=item, kind=KioskMovement.Kind.OUT, reason=KioskMovement.Reason.SALE,
                    quantity=qty, unit_price=item.price, amount=amount, receipt=receipt,
                    balance_after=item.quantity, created_by=seller,
                ))
                total += amount
            KioskMovement.objects.bulk_create(movements)
            receipt.total = total
            receipt.save(update_fields=["total"])
        return receipt


class KioskStockLineSerializer(serializers.Serializer):
    """One line of a stock-in delivery — the item, how many arrived and the
    buying price each. `unit_price` is the cost paid to the supplier."""

    item = serializers.PrimaryKeyRelatedField(queryset=KioskItem.objects.all())
    quantity = serializers.IntegerField(min_value=1)
    unit_price = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=0, label="buying price each")


class KioskPurchaseSerializer(serializers.ModelSerializer):
    """A kiosk stock-in delivery — supplier contact, the items stocked in with
    their buying prices, and how the supplier was paid (in full, part or not
    yet). Creating one writes restock lines to the stock ledger."""

    # Branch roles never send a branch — the default fills in their own and the viewset enforces it.
    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=False, allow_null=True, default=_UserBranchDefault()
    )
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    payment_status = serializers.ChoiceField(choices=KioskPurchase.PaymentStatus.choices, required=False)
    payment_status_label = serializers.CharField(source="get_payment_status_display", read_only=True)
    amount_paid = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=0, required=False)
    total = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    balance = serializers.SerializerMethodField()
    lines = KioskMovementSerializer(many=True, read_only=True)
    stock_lines = serializers.ListField(child=KioskStockLineSerializer(), write_only=True)
    created_by_name = serializers.CharField(source="created_by.get_full_name", read_only=True, default=None)

    class Meta:
        model = KioskPurchase
        fields = [
            "id", "number", "branch", "branch_name", "supplier_name", "supplier_phone",
            "payment_status", "payment_status_label", "amount_paid", "total", "balance",
            "note", "lines", "stock_lines", "created_by", "created_by_name", "created_at",
        ]
        read_only_fields = ["id", "number", "created_at"]

    def get_balance(self, obj):
        return str(obj.total - obj.amount_paid)

    def validate_supplier_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Give the supplier's name.")
        return value

    def validate_supplier_phone(self, value):
        value = _normalize_phone(value)
        if value and not _valid_phone(value):
            raise serializers.ValidationError("Enter a valid phone number.")
        return value

    def validate_stock_lines(self, value):
        if not value:
            raise serializers.ValidationError("Add at least one item to the delivery.")
        seen = set()
        for line in value:
            pk = line["item"].pk
            if pk in seen:
                raise serializers.ValidationError(
                    f"{line['item'].name} is listed more than once — combine the quantities."
                )
            seen.add(pk)
        return value

    def validate(self, attrs):
        total = sum((l["unit_price"] * l["quantity"] for l in attrs["stock_lines"]), Decimal(0))
        pay = attrs.get("payment_status", KioskPurchase.PaymentStatus.PAID)
        paid = attrs.get("amount_paid")
        if pay == KioskPurchase.PaymentStatus.PAID:
            # Fully paid — the amount is the total, whatever the client sent.
            attrs["amount_paid"] = total
        elif pay == KioskPurchase.PaymentStatus.UNPAID:
            attrs["amount_paid"] = Decimal(0)
        elif paid is None:
            raise serializers.ValidationError({"amount_paid": "Enter how much of the total was paid."})
        elif not Decimal(0) < paid < total:
            raise serializers.ValidationError(
                {"amount_paid": "A part payment must be more than zero and less than the total."}
            )
        return attrs

    def create(self, validated_data):
        lines = validated_data.pop("stock_lines")
        # `created_by` rides in as a save() kwarg naming the staff member whose
        # code approved the delivery — the restock movements file under them too.
        actor = validated_data.pop("created_by", None) or self.context["request"].user
        with transaction.atomic():
            purchase = KioskPurchase.objects.create(
                branch=validated_data["branch"],
                supplier_name=validated_data["supplier_name"],
                supplier_phone=validated_data.get("supplier_phone", ""),
                payment_status=validated_data.get("payment_status", KioskPurchase.PaymentStatus.PAID),
                amount_paid=validated_data.get("amount_paid", 0),
                note=validated_data.get("note", ""),
                created_by=actor, total=0,
            )
            # Lock the item rows in a stable order so two deliveries can't race.
            locked = {
                i.pk: i
                for i in KioskItem.objects.select_for_update().filter(pk__in=[l["item"].pk for l in lines])
            }
            total = Decimal(0)
            movements = []
            for line in lines:
                item = locked.get(line["item"].pk)
                if item is None or item.branch_id != purchase.branch_id:
                    raise serializers.ValidationError({"stock_lines": "One of the items doesn't belong to this branch."})
                qty = line["quantity"]
                item.quantity += qty
                item.save(update_fields=["quantity", "updated_at"])
                amount = line["unit_price"] * qty
                movements.append(KioskMovement(
                    item=item, kind=KioskMovement.Kind.IN, reason=KioskMovement.Reason.RESTOCK,
                    quantity=qty, unit_price=line["unit_price"], amount=amount,
                    purchase=purchase, balance_after=item.quantity, created_by=actor,
                ))
                total += amount
            KioskMovement.objects.bulk_create(movements)
            purchase.total = total
            purchase.save(update_fields=["total"])
        return purchase
