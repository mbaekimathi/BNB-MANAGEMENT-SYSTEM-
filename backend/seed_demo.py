"""Resets transactional data and seeds ~2 months of coherent demo activity.

Keeps configuration (branches, rooms + photos, extra-package catalogue,
users, branch settings, task types) and rebuilds everything a front desk
would have produced — under the shared day-session model: bookings (stays,
reservations and clustered day rests), payments filed under the member who
took them, reservation advances, credit check-outs cleared later or left
owing, extra-package sales, referral vouchers + commission payouts, credit
vouchers, one till session per business day + drawings, expenses, stock
purchases, kiosk stock + sales, room activities, payment corrections,
client suspensions/clear requests/credit transfers, KRA codes, suppliers,
tickets, attendance, task assignments, leave requests and payroll.

Every record files under a real member — never a shared desk account — so
the report staff filter splits the day by who actually did the work.
Branches missing members get a receptionist + a manager created.

Run from backend/:  .venv/Scripts/python.exe seed_demo.py
"""
import os
import random
import string
from datetime import datetime, time as dtime, timedelta
from decimal import Decimal

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

import django

django.setup()

from django.db import transaction
from django.utils import timezone

from accounts.models import User
from bnb.models import (
    Booking, BookingGuest, BookingPackage, BookingPayment,
    BookingPaymentCorrection, Branch, ClientClearRequest, ClientSuspension,
    CreditTransfer, Expense, ExtraPackage, KioskItem, KioskMovement,
    KioskPurchase, KioskReceipt, KraCode, Referral, Room, RoomActivity,
    StockPurchase, Supplier, Ticket, TicketItem, TillDrawing, TillSession,
    Voucher,
)
from bnb.serializers import _client_key_of
from hr.models import (
    Attendance, LeaveRequest, PayrollEntry, TaskAssignment, TaskType,
)

random.seed(20240817)

TZ = timezone.get_current_timezone()
TODAY = timezone.localdate()
START = TODAY - timedelta(days=60)
FUTURE = TODAY + timedelta(days=10)
DAYS = [START + timedelta(days=i) for i in range(61)]  # START … TODAY inclusive


def at(day, hour, minute=0):
    """A timezone-aware datetime on `day` — minute may overflow the hour."""
    return timezone.make_aware(datetime.combine(day, dtime.min), TZ) + timedelta(
        hours=hour, minutes=minute)


def rand_dt(day, h1=8, h2=21):
    """Random wall-clock time on `day` between h1:00 and h2:00."""
    return at(day, random.randint(h1, h2), random.randint(0, 59))


def rand_dt_biz(day):
    """Random time inside the business day that starts `day` at 08:00 and
    ends at 08:00 the next morning — the overnight till-session window —
    so plenty of stamps land after midnight. Capped at now."""
    start = at(day, 8)
    end = min(at(day + timedelta(days=1), 8), timezone.now())
    if end <= start:
        return start
    return start + timedelta(seconds=random.uniform(0, (end - start).total_seconds()))


def rand_dt_in(opened, end):
    """A random stamp inside a till window (5 min clear of each edge)."""
    lo = opened + timedelta(minutes=5)
    hi = end - timedelta(minutes=5)
    if hi <= lo:
        return lo
    return lo + timedelta(seconds=random.uniform(0, (hi - lo).total_seconds()))


def money(lo, hi, step=100):
    return Decimal(random.randrange(int(lo), int(hi) + 1, int(step)))


# ---------------------------------------------------------------- staff actors
# Records file under the member who did them — never a shared desk account —
# because that's what the report staff filter splits by.
MEMBER_POOL = [
    ("Mercy", "Wanjiru"), ("Samuel", "Njoroge"), ("Ann", "Cherono"),
    ("Kevin", "Maina"), ("Brian", "Kiprono"), ("Esther", "Moraa"),
    ("Dennis", "Ouma"), ("Ruth", "Atieno"), ("Collins", "Barasa"),
    ("Irene", "Nyakerario"), ("Felix", "Muriuki"), ("Hellen", "Kwamboka"),
]


def ensure_members(branch, pool):
    """A branch needs at least a receptionist and a manager so every record
    can name a real member — creates the missing ones with staff codes
    (desk accounts can't approve anything, they're never actors)."""
    members = list(User.objects.filter(
        branch=branch, reception_of__isnull=True, status=User.Status.ACTIVE))
    taken = set(User.objects.values_list("code", flat=True))

    def mk(role):
        first, last = next(pool)
        code = str(random.randint(300000, 899999))
        while code in taken:
            code = str(random.randint(300000, 899999))
        taken.add(code)
        u = User(
            code=code, email=f"{first.lower()}.{last.lower()}@haven.test",
            first_name=first, last_name=last, role=role, branch=branch,
            status=User.Status.ACTIVE, is_active=True)
        u.set_unusable_password()
        u.save()
        members.append(u)
        print(f"  + member {u.get_full_name()} ({u.get_role_display()}, code {code})")

    if not any(u.role == "branch_receptionist" for u in members):
        mk("branch_receptionist")
    if not any(u.role == "branch_manager" for u in members):
        mk("branch_manager")
    return members


def ensure_room_commissions(branch):
    """Referral vouchers pay a per-night commission off the room — a room
    without one matures nothing, so every active room gets a figure."""
    for room in Room.objects.filter(branch=branch, status="active", commission__isnull=True):
        room.commission = money(200, 700, 50)
        room.save(update_fields=["commission"])


def pick_actor(staff):
    """Who filed the record — receptionists do most desk work, managers some,
    other roles rarely. `staff` holds members only (no shared desk accounts)."""
    weights = [
        6 if u.role == "branch_receptionist"
        else 3 if u.role == "branch_manager" else 1
        for u in staff
    ]
    return random.choices(staff, weights=weights, k=1)[0]


def kra_code():
    return f"KRA{random.randint(10**9, 10**10 - 1)}"


# ---------------------------------------------------------------- name pools
FIRST = [
    "Wanjiru", "Otieno", "Mwangi", "Achieng", "Kiprop", "Nyambura", "Kamau",
    "Wairimu", "Mutua", "Njeri", "Omondi", "Chebet", "Maina", "Atieno",
    "Kilonzo", "Wafula", "Moraa", "Kariuki", "Anyango", "Barasa", "Wambui",
    "Gitonga", "Kerubo", "Njoroge", "Adhiambo", "Mutiso", "Nyakerario",
    "Cherono", "Muriuki", "Awuor", "Kiptoo", "Wanjiku", "Onyango", "Muthoni",
    "Simiyu", "Kwamboka", "Ruto", "Nafula", "Ogutu", "Kanini",
]
LAST = [
    "Kimani", "Odhiambo", "Ndegwa", "Juma", "Wafula", "Mbugua", "Owino",
    "Chepkirui", "Mwangi", "Akinyi", "Musyoka", "Wanjala", "Nyakundi",
    "Gichuki", "Achieng", "Baraka", "Wesonga", "Kibet", "Moraa", "Njogu",
    "Ochieng", "Wambua", "Kirwa", "Atieno", "Mulei", "Nyanchama", "Sang",
    "Wairimu", "Ogot", "Khasoa",
]
INTL = [
    ("Sarah", "Johnson", "American"), ("Michael", "Smith", "British"),
    ("Aisha", "Mohammed", "Tanzanian"), ("David", "Mugisha", "Ugandan"),
    ("Emma", "van der Berg", "Dutch"), ("Lucas", "Muller", "German"),
    ("Priya", "Sharma", "Indian"), ("Chen", "Wei", "Chinese"),
    ("Fatuma", "Hassan", "Somali"), ("Jean", "Uwase", "Rwandan"),
    ("Maria", "Santos", "Brazilian"), ("Tom", "Baker", "British"),
    ("Grace", "Nakato", "Ugandan"), ("Peter", "Mwalimu", "Tanzanian"),
]
NATIONALITIES = ["Kenyan"] * 7 + ["Ugandan", "Tanzanian", "British", "American",
                                "German", "Dutch", "Indian", "Rwandan", "Somali", "Nigerian"]
EMAIL_HOSTS = ["gmail.com", "gmail.com", "yahoo.com", "outlook.com", "hotmail.com"]

SUPPLIERS = [
    ("Naivas Supermarket", "0711002200"), ("KAPA Oil Refineries", "0722334455"),
    ("Bidco Africa", "0733445566"), ("ElecTric Solutions Ltd", "0744556677"),
    ("Aqua Pure Supplies", "0755667788"), ("Mama Mboga Fresh", "0766778899"),
    ("CleanCo Distributors", "0777889900"), ("Kenchic Ltd", "0788990011"),
    ("Brookside Dairy", "0799001122"), ("Unga Farm Care", "0700112233"),
]
STOCK_ITEMS = [
    ("Bottled water 500ml (crate)", 24, 280), ("Soda 300ml (crate)", 24, 480),
    ("Minute Maid juice 400ml (crate)", 12, 540), ("Beer assorted (crate)", 24, 2400),
    ("Toilet paper (bale)", 48, 620), ("Bath soap (carton)", 72, 1150),
    ("Laundry detergent 5kg", 4, 1450), ("Toothpaste & brush kit (box)", 50, 800),
    ("Instant coffee sachets (box)", 100, 950), ("Tea bags (box)", 100, 780),
    ("Sugar 2kg", 10, 380), ("Milk UHT 500ml (case)", 12, 660),
    ("Snack biscuits (carton)", 60, 900), ("Disinfectant 5L", 4, 980),
]
EXPENSE_POOL = [
    ("utilities", "Kenya Power electricity bill", (8000, 24000)),
    ("utilities", "County water bill", (2500, 8000)),
    ("utilities", "Zuku fibre internet", (4499, 4499)),
    ("supplies", "Housekeeping supplies", (1500, 6000)),
    ("supplies", "Guest toiletries restock", (1200, 4500)),
    ("maintenance", "Plumber — leaking pipes repair", (1500, 7000)),
    ("maintenance", "Electrician — faulty sockets", (1200, 5500)),
    ("maintenance", "AC servicing — rooms block", (3000, 9000)),
    ("maintenance", "Fumigation service", (6000, 14000)),
    ("transport", "Fuel for shuttle van", (3000, 8000)),
    ("food_beverage", "Fresh produce — kitchen", (2000, 7000)),
    ("food_beverage", "Bakery — breakfast bread", (800, 2500)),
    ("marketing", "Facebook ads boost", (1500, 5000)),
    ("salaries", "Casual workers — garden & cleaning", (2000, 6000)),
    ("other", "Security company monthly fee", (9000, 15000)),
    ("other", "Garbage collection fee", (1500, 3500)),
]
TICKET_TEMPLATES = {
    "maintenance": [
        "Leaking shower head", "AC not cooling", "TV remote not working",
        "Door lock jammed", "Hot water not working", "Broken window latch",
        "Toilet cistern running", "Ceiling fan noisy", "Socket sparking",
        "Bed frame loose",
    ],
    "housekeeping": [
        "Deep clean after checkout", "Stained bedsheets replacement",
        "Carpet shampoo needed", "Extra towels requested",
        "Balcony rails need scrubbing", "Curtain rail fell off",
    ],
    "guest_request": [
        "Late checkout request", "Baby cot requested", "Extra pillows",
        "Airport pickup enquiry", "Early breakfast request",
    ],
    "complaint": [
        "Noise from neighbouring room", "Slow Wi-Fi in room",
        "Cold breakfast complaint", "Mosquitoes in room",
    ],
    "it_system": ["POS printer jammed", "Wi-Fi router restart — block B", "Key card encoder fault"],
    "inventory": ["Towel stock running low", "Minibar items short"],
    "other": ["Signage for parking", "Garden lighting review"],
}
DRAWING_REASONS = {
    "cash": ["Banked to KCB", "Banked to Equity", "Cash to manager", "Change float top-up"],
    "mpesa": ["M-Pesa float withdrawal to bank", "Till sweep to head office", "Sent to supplier via M-Pesa"],
    "visa": ["Card settlement transfer", "Card float to bank"],
}
TASK_NAMES = ["Room cleaning", "Breakfast prep", "Laundry & linen", "Grounds & pool",
              "Maintenance check", "Front desk cover", "Stock take"]
DRAWING_GIVERS = ["Branch manager", "Accountant", "Head office", "Owner"]


def phone():
    return f"07{random.randint(10, 99)}{random.randint(100000, 999999)}"


def guest():
    """(name, phone, email, nationality) — mostly Kenyan, some international."""
    if random.random() < 0.72:
        first, last = random.choice(FIRST), random.choice(LAST)
        nationality = random.choice(NATIONALITIES)
    else:
        first, last, nationality = random.choice(INTL)
    name = f"{first} {last}"
    email = f"{first.lower()}.{last.lower().replace(' ', '')}@{random.choice(EMAIL_HOSTS)}" if random.random() < 0.6 else ""
    return name, phone(), email, nationality


def mpesa_ref():
    return "".join(random.choices(string.ascii_uppercase + string.digits, k=10))


def pay_ref(method):
    if method == "mpesa":
        return mpesa_ref()
    if method == "visa":
        return f"VISA-{random.randint(100000, 999999)}"
    if method == "bank":
        return f"TRF{random.randint(10000000, 99999999)}"
    return ""


def overlaps(intervals, start, end):
    return any(s < end and start < e for s, e in intervals)


def wipe():
    """Delete every transactional record — config stays."""
    order = [
        ("payment corrections", BookingPaymentCorrection),
        ("kiosk movements", KioskMovement), ("kiosk receipts", KioskReceipt),
        ("kiosk purchases", KioskPurchase), ("kiosk items", KioskItem),
        ("kra codes", KraCode),
        ("expenses", Expense), ("room activities", RoomActivity),
        ("till drawings", TillDrawing), ("till sessions", TillSession),
        ("stock purchases", StockPurchase), ("suppliers", Supplier),
        ("vouchers", Voucher), ("referrals", Referral),
        ("credit transfers", CreditTransfer), ("clear requests", ClientClearRequest),
        ("client suspensions", ClientSuspension),
        ("booking payments", BookingPayment), ("booking packages", BookingPackage),
        ("booking guests", BookingGuest), ("bookings", Booking),
        ("tickets", Ticket), ("task assignments", TaskAssignment),
        ("attendance", Attendance), ("leave requests", LeaveRequest), ("payroll", PayrollEntry),
    ]
    for label, model in order:
        n = model.objects.count()
        model.objects.all().delete()
        print(f"  wiped {n:>5} {label}")


def make_payment(booking, amount, method, when, actor, prepayment=False, note=""):
    """A payment row filed under the member who took the money — `when` is the
    stamp reports bucket it by, `prepayment` marks money collected while the
    booking was still `reserved` (an advance on a reservation)."""
    p = BookingPayment.objects.create(
        booking=booking, amount=amount,
        method=method, reference=pay_ref(method), note=note,
        prepayment=prepayment, created_by=actor,
    )
    BookingPayment.objects.filter(pk=p.pk).update(created_at=when, paid_at=when)
    p.created_at = p.paid_at = when
    return p


def weighted_method():
    return random.choices(
        ["mpesa", "cash", "visa", "bank", "other"],
        weights=[52, 30, 12, 3, 3], k=1,
    )[0]


def seed_bookings(branch, staff, rooms, busy):
    """Walk each active room day-by-day filling it like a real register.
    Returns (bookings, payments) — payments is a flat list the till seeder
    buckets into sessions by their actual window."""
    bookings = []
    payments = []
    catalogue = list(ExtraPackage.objects.filter(branch=branch, status="active"))

    def record_payment(p):
        payments.append(p)

    def make_booking(room, start_dt, end_dt, kind):
        name, ph, em, nat = guest()
        booked_ahead = start_dt.date() > TODAY or random.random() < 0.55
        if booked_ahead:
            created = start_dt - timedelta(days=random.randint(1, 12), hours=random.randint(0, 10))
            if created > timezone.now():
                created = timezone.now() - timedelta(hours=random.randint(1, 6))
            if created.date() < START:
                created = at(START, 9) + timedelta(minutes=random.randint(0, 300))
            kind = kind if kind == Booking.Kind.DAY_REST else Booking.Kind.RESERVATION
        else:
            created = start_dt - timedelta(hours=random.randint(0, 3))
        if end_dt <= timezone.now():
            status = Booking.Status.COMPLETED
        elif start_dt <= timezone.now():
            status = Booking.Status.OCCUPIED
        else:
            status = Booking.Status.RESERVED
        b = Booking.objects.create(
            branch=branch, room=room, guest_name=name, guest_phone=ph, guest_email=em,
            guest_id_type=random.choice(["national_id", "national_id", "passport", "driving_licence"]),
            guest_id_number=f"{random.randint(10000000, 39999999)}" if random.random() < 0.8 else "",
            guest_nationality=nat, guests=1, kind=kind, status=status,
            start=start_dt, end=end_dt, created_by=pick_actor(staff),
        )
        Booking.objects.filter(pk=b.pk).update(created_at=created, updated_at=created)
        b.created_at = created
        busy[room.id].append((start_dt, end_dt))
        return b

    def add_packages(b):
        if random.random() < 0.38 and catalogue:
            for _ in range(random.choices([1, 2, 3], weights=[65, 25, 10])[0]):
                pkg = random.choice(catalogue)
                bp = BookingPackage.objects.create(booking=b, package=pkg, name=pkg.name, amount=pkg.amount)
                BookingPackage.objects.filter(pk=bp.pk).update(
                    created_at=rand_dt(min(timezone.localdate(), (b.start + timedelta(days=random.randint(0, 1))).date()))
                )

    def bill_of(b):
        day_rest = b.kind == Booking.Kind.DAY_REST
        days = {b.room_id: 1 if day_rest else
                max(1, round((b.end - b.start).total_seconds() / 86400))}
        prices = {b.room_id: (b.room.day_rest_price or b.room.price) if day_rest else b.room.price}
        return sum(prices[r] * n for r, n in days.items()) + sum(
            p.amount for p in b.extra_packages.all())

    def add_payments(b, bill):
        if b.status == Booking.Status.CANCELLED:
            return
        stay_day = timezone.localtime(b.start).date()
        last_day = min(timezone.localtime(b.end).date(), TODAY)
        paid_target = bill
        if b.status == Booking.Status.COMPLETED and random.random() < 0.18:
            paid_target = (bill * random.randint(60, 90) // 100)  # left owing at checkout
        elif b.status == Booking.Status.OCCUPIED:
            paid_target = (bill * random.randint(55, 100) // 100)
        elif b.status == Booking.Status.RESERVED:
            paid_target = (bill * random.choice([0, 30, 50, 100]) // 100)
        if paid_target <= 0:
            return

        # Advance deposit for reservations made ahead of the stay.
        remaining = paid_target
        if (b.kind == Booking.Kind.RESERVATION and paid_target >= bill * Decimal("0.3")
                and random.random() < 0.5):
            dep = min((bill * random.randint(25, 50) // 100).quantize(Decimal("1")), remaining)
            b.deposit = dep
            b.save(update_fields=["deposit"])
            # Deposit lands as a payment too? No — `paid` = deposit + payments.
            remaining -= dep
        if remaining <= 0:
            return

        if b.status == Booking.Status.RESERVED:
            # The advance on the reservation — collected ahead of the stay.
            record_payment(make_payment(
                b, remaining, weighted_method(),
                rand_dt_biz(timezone.localtime(b.created_at).date()),
                pick_actor(staff), prepayment=True, note="Reservation advance"))
            return

        # Split the balance into 1–2 payments across the stay.
        parts = [remaining]
        if remaining > 8000 and random.random() < 0.2:
            first = (remaining * random.randint(40, 65) // 100).quantize(Decimal("1"))
            parts = [first, remaining - first]
        for i, amt in enumerate(parts):
            when = rand_dt_biz(min(stay_day + timedelta(days=i), last_day))
            record_payment(make_payment(
                b, amt, weighted_method(), when, pick_actor(staff),
                prepayment=when < timezone.localtime(b.start)))

        # A guest who left owing either stays out on credit or clears the
        # balance days later — the clearing payment lands in a later till.
        if b.status == Booking.Status.COMPLETED and paid_target < bill:
            if random.random() < 0.5:
                b.status = Booking.Status.CREDIT
                b.save(update_fields=["status"])
            else:
                clear_day = min(last_day + timedelta(days=random.randint(1, 6)), TODAY)
                record_payment(make_payment(
                    b, bill - paid_target, weighted_method(), rand_dt_biz(clear_day),
                    pick_actor(staff), note="Balance cleared after checkout"))

    for room in rooms:
        cursor = START
        while cursor <= FUTURE:
            weekend = cursor.weekday() >= 4
            occ = 0.62 if weekend else 0.45
            if cursor > TODAY:
                occ = 0.30  # forward reservations
            r = random.random()
            if r < 0.12 and cursor <= TODAY:
                # Day rests — same-day in/out. Most are one guest, but busy
                # days stack two or three back-to-back so a room logs
                # several guests inside a single till session.
                slots = random.choices([1, 2, 3], weights=[62, 28, 10])[0]
                windows = [(9, 12), (13, 16), (17, 20)]
                for h1, h2 in windows[:slots]:
                    b = make_booking(
                        room, at(cursor, h1, random.choice([0, 15, 30])),
                        at(cursor, h2, random.choice([0, 30])), Booking.Kind.DAY_REST)
                    add_packages(b)
                    add_payments(b, bill_of(b))
                    bookings.append(b)
                cursor += timedelta(days=1)
            elif r < occ:
                nights = random.choices([1, 2, 3, 4, 5, 7], weights=[34, 30, 17, 9, 6, 4])[0]
                # Hours past 24 roll into the small hours of the next day —
                # late walk-ins are how a desk that never closes really books.
                start_dt = at(cursor, random.choice(
                    [11, 12, 13, 14, 15, 18, 20, 22, 25, 27]), random.choice([0, 15, 30, 45]))
                end_dt = at(cursor + timedelta(days=nights), random.choice([9, 10, 11]), random.choice([0, 15, 30]))
                b = make_booking(room, start_dt, end_dt, Booking.Kind.STAY)
                add_packages(b)
                add_payments(b, bill_of(b))
                bookings.append(b)
                cursor += timedelta(days=nights + random.choice([0, 0, 1, 2]))
            else:
                cursor += timedelta(days=1)

    # A handful of cancelled bookings (don't block rooms, mostly unpaid).
    for _ in range(max(3, len(bookings) // 40)):
        room = random.choice(rooms)
        day = START + timedelta(days=random.randint(0, 68))
        name, ph, em, nat = guest()
        b = Booking.objects.create(
            branch=branch, room=room, guest_name=name, guest_phone=ph, guest_email=em,
            guest_nationality=nat, guests=1, kind=Booking.Kind.RESERVATION,
            status=Booking.Status.CANCELLED,
            start=at(day, 14), end=at(day + timedelta(days=random.randint(1, 3)), 11),
            created_by=pick_actor(staff),
        )
        Booking.objects.filter(pk=b.pk).update(created_at=at(day - timedelta(days=random.randint(1, 7)), 10))
        bookings.append(b)

    return bookings, payments


def seed_tills(branch, staff, payments):
    """One till per business day — the session opens in the morning and runs
    overnight, ending ~08:00 the next morning where the next session picks
    up, so the window always crosses midnight (never ends at 00:00). M-Pesa/
    card balances carry over day to day; the day's cash is mostly banked by
    a closing-time drawing so the drawer lands near its float, with
    occasional over/short like a real count."""
    mpesa_bal, card_bal = money(20000, 45000, 1000), money(10000, 25000, 1000)
    sessions = {}
    opened = None
    for day in DAYS:
        # The window opens where yesterday's session handed over (the first
        # day opens ~07:00) and ends ~08:00 the next morning — contiguous,
        # never overlapping.
        opened = opened or at(day, 6, 45 + random.randint(0, 30))
        end = at(day, 32, random.randint(0, 20))  # ~08:00 the next morning
        # Channel totals come from payments stamped inside this window —
        # the same [opened_at, closed_at) slice the till report buckets on.
        live_end = end if day < TODAY else timezone.now()
        in_window = [p for p in payments if opened <= p.created_at < live_end]
        cash_in = sum(p.amount for p in in_window if p.method == "cash")
        mpesa_in = sum(p.amount for p in in_window if p.method == "mpesa")
        card_in = sum(p.amount for p in in_window if p.method in ("visa",))

        sess = TillSession.objects.create(
            branch=branch, opening_float=money(3000, 6000, 500),
            opening_mpesa=mpesa_bal, opening_card=card_bal,
            note="", opened_by=pick_actor(staff),
        )
        TillSession.objects.filter(pk=sess.pk).update(opened_at=opened)
        sess.opened_at = opened

        # Mid/late-session drawings — keep cash draws under what the drawer
        # holds. They stamp anywhere in the window, nights included.
        draws = []
        if cash_in > 4000 and random.random() < 0.75:
            amt = min(money(2000, int(cash_in), 500), cash_in - 500)
            if amt > 0:
                d = TillDrawing.objects.create(
                    session=sess, method="cash", amount=amt,
                    reason=random.choice(DRAWING_REASONS["cash"]),
                    given_to=random.choice(DRAWING_GIVERS), created_by=pick_actor(staff))
                TillDrawing.objects.filter(pk=d.pk).update(created_at=rand_dt_in(opened, live_end))
                draws.append(d)
        if mpesa_in > 10000 and random.random() < 0.4:
            d = TillDrawing.objects.create(
                session=sess, method="mpesa", amount=money(5000, int(min(mpesa_in, 60000)), 1000),
                reason=random.choice(DRAWING_REASONS["mpesa"]),
                given_to=random.choice(DRAWING_GIVERS), created_by=pick_actor(staff))
            TillDrawing.objects.filter(pk=d.pk).update(created_at=rand_dt_in(opened, live_end))
            draws.append(d)
        if card_in > 8000 and random.random() < 0.2:
            d = TillDrawing.objects.create(
                session=sess, method="visa", amount=money(5000, int(min(card_in, 30000)), 1000),
                reason=random.choice(DRAWING_REASONS["visa"]),
                given_to=random.choice(DRAWING_GIVERS), created_by=pick_actor(staff))
            TillDrawing.objects.filter(pk=d.pk).update(created_at=rand_dt_in(opened, live_end))
            draws.append(d)

        cash_drawn = sum(d.amount for d in draws if d.method == "cash")
        expected = sess.opening_float + cash_in - cash_drawn
        expected_mpesa = sess.opening_mpesa + mpesa_in - sum(d.amount for d in draws if d.method == "mpesa")
        expected_card = sess.opening_card + card_in - sum(d.amount for d in draws if d.method == "visa")
        # Close every past day; leave today open for the counter.
        if day < TODAY:
            variance = random.choices(
                [0, random.randint(-250, -40), random.randint(40, 150)],
                weights=[80, 12, 8])[0]
            sess.closing_count = max(Decimal(0), expected + Decimal(variance))
            sess.closing_mpesa = expected_mpesa
            sess.closing_card = expected_card
            sess.closed_by = random.choice(staff)
            sess.closing_note = "" if variance == 0 else ("Counted short" if variance < 0 else "Slightly over")
            sess.closed_at = end
            sess.save()
            # The next session opens the moment this one hands over.
            opened = sess.closed_at

        # Balances carry into tomorrow's opening figures.
        mpesa_bal += mpesa_in - sum(d.amount for d in draws if d.method == "mpesa")
        card_bal += card_in - sum(d.amount for d in draws if d.method == "visa")
        sessions[day] = sess
    return sessions


def seed_spend(branch, staff, sessions):
    """Expenses + stock purchases pinned to each business day's till session."""
    for day in DAYS:
        sess = sessions[day]
        end = sess.closed_at or timezone.now()
        # 1–2 expenses most days; pending occasionally.
        for _ in range(random.choices([0, 1, 2], weights=[30, 50, 20])[0]):
            cat, name, (lo, hi) = random.choice(EXPENSE_POOL)
            sname, sph = random.choice(SUPPLIERS)
            e = Expense.objects.create(
                branch=branch, session=sess, category=cat, name=name,
                amount=money(lo, hi), supplier_name=sname, supplier_phone=sph,
                payment_status=random.choices(["paid", "pending"], weights=[88, 12])[0],
                created_by=random.choice(staff))
            Expense.objects.filter(pk=e.pk).update(
                created_at=rand_dt_in(sess.opened_at, end), updated_at=rand_dt_in(sess.opened_at, end))
            Supplier.register(branch, sname, sph)
        # Stock top-ups a few times a week.
        if random.random() < 0.38:
            for _ in range(random.choices([1, 2], weights=[75, 25])[0]):
                item, qty_u, unit = random.choice(STOCK_ITEMS)
                qty = random.choices([1, 2, 3], weights=[60, 30, 10])[0]
                sname, sph = random.choice(SUPPLIERS[:6])
                sp = StockPurchase.objects.create(
                    branch=branch, session=sess, supplier_name=sname, supplier_phone=sph,
                    item=item, quantity=qty * qty_u, unit_price=Decimal(unit),
                    payment_status=random.choices(["paid", "pending"], weights=[85, 15])[0],
                    created_by=random.choice(staff))
                StockPurchase.objects.filter(pk=sp.pk).update(
                    created_at=rand_dt_in(sess.opened_at, end), updated_at=rand_dt_in(sess.opened_at, end))
                Supplier.register(branch, sname, sph)


def seed_referrals_vouchers(branch, staff, sessions, bookings):
    """Gift vouchers from referrals + credit vouchers from room changes —
    some matured commissions get paid out as commission expenses."""
    completed = [b for b in bookings if b.status == Booking.Status.COMPLETED]
    names_pool = [b.guest_name for b in completed[:40]] or ["Regular Guest"]
    referred = random.sample(
        [b for b in bookings if b.status != Booking.Status.CANCELLED],
        k=max(4, len(bookings) // 9))
    day_sessions = {d: s for d, s in sessions.items()}
    for b in referred:
        ref = Referral.objects.create(
            branch=branch, booking=b,
            referrer_name=random.choice(names_pool), referrer_phone=phone(),
            payout_method=random.choice(["cash", "mpesa"]),
            auto_payout=random.random() < 0.5)
        ref.created_at = max(timezone.localtime(b.created_at), at(START, 8))
        Referral.objects.filter(pk=ref.pk).update(created_at=ref.created_at)
        # Some matured commissions get handed over at the counter — the payout
        # files as a commission expense on the till covering when it left.
        matured = ref.matured_commission
        if matured > 0 and random.random() < 0.45:
            day = min(timezone.localtime(b.end).date() + timedelta(days=random.randint(1, 10)), TODAY)
            sess = day_sessions.get(day)
            if sess:
                when = rand_dt_in(sess.opened_at, sess.closed_at or timezone.now())
                exp = ref.record_payout(matured, sess, created_by=pick_actor(staff))
                Expense.objects.filter(pk=exp.pk).update(created_at=when, updated_at=when)
                ref.redeemed_at = when
                ref.redeemed_by = exp.created_by
                Referral.objects.filter(pk=ref.pk).update(redeemed_at=when, redeemed_by=exp.created_by)

    for b in random.sample(completed, k=min(len(completed), random.randint(4, 7))):
        v = Voucher.objects.create(
            branch=branch, booking=b, kind="credit", amount=money(500, 3500, 100),
            guest_name=b.guest_name, guest_phone=b.guest_phone)
        issued = timezone.localtime(b.end).date()
        v.created_at = rand_dt(issued, 9, 12)
        Voucher.objects.filter(pk=v.pk).update(created_at=v.created_at)
        if random.random() < 0.5:
            when = rand_dt(min(issued + timedelta(days=random.randint(3, 20)), TODAY))
            v.redeemed_at, v.redeemed_by = when, pick_actor(staff)
            v.save()
            Voucher.objects.filter(pk=v.pk).update(redeemed_at=when)


KIOSK_STOCK = [
    ("Still water 500ml", "drinks", 80), ("Soda 300ml", "drinks", 120),
    ("Minute Maid 400ml", "drinks", 150), ("Energy drink", "drinks", 250),
    ("Pringles can", "snacks", 350), ("Chocolate bar", "snacks", 180),
    ("Biscuits pack", "snacks", 150), ("Groundnuts 100g", "snacks", 100),
    ("Toiletries kit", "toiletries", 650), ("Painkillers strip", "toiletries", 120),
]


def seed_kiosk(branch, staff, sessions):
    """Kiosk stock + daily counter sales — every sale/restock is a receipt or
    purchase whose KioskMovement rows keep the stock ledger consistent."""
    items = []
    for name, cat, price in KIOSK_STOCK:
        it = KioskItem.objects.create(
            branch=branch, name=name, category=cat, price=Decimal(price),
            quantity=0, created_by=random.choice(staff))
        KioskItem.objects.filter(pk=it.pk).update(created_at=at(START, 7), updated_at=at(START, 7))
        items.append(it)

    def set_qty(it):
        KioskItem.objects.filter(pk=it.pk).update(quantity=it.quantity)

    for day in DAYS:
        sess = sessions[day]
        end = sess.closed_at or timezone.now()
        # A supplier restock a couple of times a week.
        if random.random() < 0.3:
            picks = random.sample(items, k=random.randint(2, 5))
            sname, sph = random.choice(SUPPLIERS)
            pur = KioskPurchase.objects.create(
                branch=branch, supplier_name=sname, supplier_phone=sph,
                created_by=pick_actor(staff))
            when = rand_dt_in(sess.opened_at, end)
            moves, total = [], Decimal(0)
            for it in picks:
                qty = random.randint(10, 40)
                unit = (it.price * Decimal("0.65")).quantize(Decimal("1"))
                moves.append(KioskMovement.objects.create(
                    item=it, kind="in", reason="restock", purchase=pur,
                    quantity=qty, unit_price=unit, amount=unit * qty,
                    balance_after=it.quantity + qty, created_by=pur.created_by).pk)
                it.quantity += qty
                total += unit * qty
                set_qty(it)
            pur.total = total
            status = random.choices(["paid", "partial", "unpaid"], weights=[78, 12, 10])[0]
            pur.payment_status = status
            pur.amount_paid = total if status == "paid" else \
                (total // 2 if status == "partial" else Decimal(0))
            pur.save()
            KioskPurchase.objects.filter(pk=pur.pk).update(created_at=when)
            KioskMovement.objects.filter(pk__in=moves).update(created_at=when)
            Supplier.register(branch, sname, sph)
        # Counter sales most days.
        for _ in range(random.choices([0, 1, 2, 3], weights=[22, 38, 28, 12])[0]):
            avail = [it for it in items if it.quantity > 0]
            if not avail:
                break
            rec = KioskReceipt.objects.create(
                branch=branch,
                method=random.choices(["cash", "mpesa", "visa", "other"], weights=[55, 35, 6, 4])[0],
                created_by=pick_actor(staff))
            when = rand_dt_in(sess.opened_at, end)
            moves, total = [], Decimal(0)
            for it in random.sample(avail, k=min(len(avail), random.randint(1, 3))):
                qty = random.randint(1, min(3, it.quantity))
                moves.append(KioskMovement.objects.create(
                    item=it, kind="out", reason="sale", receipt=rec,
                    quantity=qty, unit_price=it.price, amount=it.price * qty,
                    balance_after=it.quantity - qty, created_by=rec.created_by).pk)
                it.quantity -= qty
                total += it.price * qty
                set_qty(it)
            rec.total = total
            rec.save()
            KioskReceipt.objects.filter(pk=rec.pk).update(created_at=when)
            KioskMovement.objects.filter(pk__in=moves).update(created_at=when)


def seed_kra(branch):
    """KRA/ETR transaction codes stamped on a share of the money records —
    payments, expenses, stock buys and till drawings."""
    def stamp(kind, rows, share):
        for rid, cat, by in random.sample(rows, min(len(rows), int(len(rows) * share))):
            k = KraCode.objects.create(
                branch=branch, kind=kind, record_id=rid, code=kra_code(), created_by_id=by)
            KraCode.objects.filter(pk=k.pk).update(
                created_at=cat + timedelta(minutes=random.randint(1, 25)),
                updated_at=cat + timedelta(minutes=random.randint(1, 25)))

    stamp("payment", list(BookingPayment.objects.filter(
        booking__branch=branch, voided_at__isnull=True, amount__gt=0
    ).values_list("id", "created_at", "created_by")), 0.35)
    stamp("expense", list(Expense.objects.filter(
        branch=branch, referral__isnull=True
    ).values_list("id", "created_at", "created_by")), 0.4)
    stamp("drawing", list(TillDrawing.objects.filter(
        session__branch=branch
    ).values_list("id", "created_at", "created_by")), 0.3)
    stamp("stock", list(StockPurchase.objects.filter(
        branch=branch
    ).values_list("id", "created_at", "created_by")), 0.35)


ACTIVITY_POOL = [
    ("cleaning", "Post-checkout deep clean", (900, 2400)),
    ("maintenance", "AC repair — room block", (2500, 6500)),
    ("maintenance", "Plumbing — hot water line", (1500, 4000)),
    ("pest_control", "Quarterly fumigation", (6000, 12000)),
    ("inspection", "Fire safety inspection", (2000, 4500)),
    ("setup", "Conference room setup", (800, 2000)),
    ("other", "Laundry service — linens", (1200, 3500)),
]


def seed_activities(branch, staff, sessions):
    """Room activities — a paid one doubles as a branch expense (the model
    syncs it); its session + stamps get pinned to the covering till."""
    for day in DAYS:
        if random.random() < 0.22:
            sess = sessions[day]
            end = sess.closed_at or timezone.now()
            cat, name, (lo, hi) = random.choice(ACTIVITY_POOL)
            a = RoomActivity.objects.create(
                branch=branch, category=cat, name=name, amount=money(lo, hi),
                payment_status=random.choices(["paid", "pending"], weights=[70, 30])[0],
                created_by=pick_actor(staff))
            when = rand_dt_in(sess.opened_at, end)
            RoomActivity.objects.filter(pk=a.pk).update(created_at=when, updated_at=when)
            exp = a.expenses.first()
            if exp:
                Expense.objects.filter(pk=exp.pk).update(
                    session_id=sess.id, created_at=when, updated_at=when)


CORRECTION_REASONS = [
    "Wrong amount keyed", "M-Pesa reference corrected", "Method mis-keyed",
    "Receipt re-issued", "Charge posted twice",
]


def seed_corrections(branch, staff):
    """Payment audit history — a few corrections on recent payments, a few
    voided rows, and early-departure refund legs (negative payments)."""
    pays = list(BookingPayment.objects.filter(
        booking__branch=branch, voided_at__isnull=True, amount__gt=0,
    ).order_by("-created_at")[:80])
    for p in random.sample(pays, min(12, len(pays))):
        field = random.choice(["amount", "method", "reference"])
        if field == "amount":
            old = (p.amount + Decimal(random.choice([500, -800, 1200]))).quantize(Decimal("0.01"))
            changes = {"amount": [str(old), str(p.amount)]}
        elif field == "method":
            changes = {"method": [random.choice(["cash", "mpesa", "visa"]), p.method]}
        else:
            changes = {"reference": ["", p.reference]}
        c = BookingPaymentCorrection.objects.create(
            payment=p, changes=changes, reason=random.choice(CORRECTION_REASONS),
            corrected_by=pick_actor(staff))
        BookingPaymentCorrection.objects.filter(pk=c.pk).update(
            created_at=p.created_at + timedelta(minutes=random.randint(15, 720)))
    for p in random.sample(pays, min(5, len(pays))):
        p.voided_at = p.created_at + timedelta(hours=random.randint(1, 20))
        p.voided_by = pick_actor(staff)
        p.void_reason = random.choice(["Duplicate entry", "Wrong guest", "Keyed by mistake"])
        p.save()
    # Early-departure refunds — negative legs through a recent till.
    done = [b for b in Booking.objects.filter(
        branch=branch, status__in=["completed", "credit"]).order_by("-end")[:40]]
    for b in random.sample(done, min(5, len(done))):
        when = rand_dt_biz(min(timezone.localtime(b.end).date(), TODAY))
        make_payment(b, -money(800, 4000), weighted_method(), when,
                     pick_actor(staff), note="Early departure refund")


def seed_client_records(branch, staff, bookings):
    """Client-account flags — suspensions on chronic debtors, a cleared and a
    pending clear request, and a credit moved between clients."""
    manager = next((u for u in staff if u.role == "branch_manager"), staff[0])
    credits = [b for b in bookings if b.status == Booking.Status.CREDIT]
    for b in credits[:2]:
        s = ClientSuspension.objects.create(
            branch=branch, key=b.client_key,
            reason="Unpaid balance — settle before next stay",
            created_by=manager)
        when = rand_dt_biz(min(timezone.localtime(b.end).date(), TODAY))
        ClientSuspension.objects.filter(pk=s.pk).update(created_at=when)
    for b in credits[:3]:
        approved = random.random() < 0.6
        when = rand_dt_biz(min(timezone.localtime(b.end).date() + timedelta(days=1), TODAY))
        cr = ClientClearRequest.objects.create(
            branch=branch, key=b.client_key, guest_name=b.guest_name,
            guest_phone=b.guest_phone, guest_email=b.guest_email,
            guest_id_type=b.guest_id_type, guest_id_number=b.guest_id_number,
            guest_nationality=b.guest_nationality,
            reason="Client cleared the outstanding balance",
            status="approved" if approved else "pending",
            requested_by=pick_actor(staff),
            decided_by=manager if approved else None,
            decided_at=when if approved else None,
            cleared_at=when if approved else None,
            cleared_branches=[branch.id] if approved else [])
        ClientClearRequest.objects.filter(pk=cr.pk).update(created_at=when)
    if credits:
        b = random.choice(credits)
        name, ph, em, _nat = guest()
        ct = CreditTransfer.objects.create(
            branch=branch, booking=b, from_key=b.client_key, from_name=b.guest_name,
            to_key=_client_key_of(name, ph, em, ""), to_name=name, to_phone=ph,
            amount=money(1000, 6000), status="accepted",
            requested_by=pick_actor(staff), decided_by=manager)
        when = rand_dt_biz(min(timezone.localtime(b.end).date(), TODAY))
        CreditTransfer.objects.filter(pk=ct.pk).update(created_at=when, decided_at=when)


def seed_tickets(branch, staff, rooms):
    pool = []
    for cat, titles in TICKET_TEMPLATES.items():
        pool += [(cat, t) for t in titles]
    for _ in range(random.randint(26, 34)):
        cat, title = random.choice(pool)
        created_day = START + timedelta(days=random.randint(0, 61))
        created = rand_dt(created_day, 7, 20)
        resolved = created_day < TODAY - timedelta(days=2) or random.random() < 0.4
        status = random.choice(["resolved", "resolved", "closed"]) if resolved else \
            random.choice(["open", "assigned", "in_progress", "on_hold"])
        room = random.choice(rooms) if random.random() < 0.75 else None
        tk = Ticket.objects.create(
            branch=branch, title=title, category=cat,
            priority=random.choices(["low", "medium", "high", "urgent"], weights=[25, 45, 22, 8])[0],
            status=status, room=room,
            location="" if room else random.choice(["Lobby", "Kitchen", "Parking", "Pool area", "Corridor"]),
            reported_by=random.choice(staff),
            source=random.choices(["reception", "phone", "other"], weights=[70, 20, 10])[0],
            assigned_to=random.choice(staff) if random.random() < 0.7 else None,
            assignee_name="" if random.random() < 0.7 else random.choice(
                ["QuickFix Plumbers", "ElecTric Solutions", "CoolAir Services"]),
            due=created_day + timedelta(days=random.randint(1, 5)),
            resolved_at=(created + timedelta(hours=random.randint(2, 72))) if resolved else None,
        )
        if resolved and cat == "maintenance" and random.random() < 0.6:
            tk.labour_cost = money(500, 4500, 100)
            for _ in range(random.randint(1, 3)):
                TicketItem.objects.create(
                    ticket=tk, name=random.choice(
                        ["Shower head", "Pipe fittings", "Fuses & bulbs", "Door hinges",
                         "Silicone sealant", "AC filter", "Tap washers", "Paint touch-up"]),
                    price=money(150, 1800, 50))
        tk.save()
        Ticket.objects.filter(pk=tk.pk).update(created_at=created, updated_at=created)


def seed_hr(branch, staff, hr_done=None):
    """Attendance for the last 60 days, task assignments, leave, payroll."""
    desk = staff[0]
    # A shared employee (one manager covering several branches) already has
    # their rows from the first branch — `one_attendance_per_day` and
    # `one_payslip_per_month` are global employee-level uniques, so reseeding
    # them would collide. `hr_done` tracks (kind, employee) already seeded.
    hr_done = hr_done if hr_done is not None else set()
    for emp in staff:
        if ("attendance", emp.pk) in hr_done:
            continue
        hr_done.add(("attendance", emp.pk))
        for day in DAYS:
            r = random.random()
            off = day.weekday() == 6 or r < 0.08
            if off:
                st, cin, cout = "off", None, None
            elif r < 0.2:
                st = "late"
                cin, cout = dtime(8, random.randint(5, 55)), dtime(18, random.randint(0, 30))
            else:
                st = "present"
                cin, cout = dtime(6, random.randint(50, 59)) if random.random() < 0.5 else \
                    dtime(7, random.randint(0, 15)), dtime(18, random.randint(0, 45))
            if day == TODAY and timezone.localtime().hour < 18:
                cout = None
            Attendance.objects.create(
                employee=emp, date=day, status=st, clock_in=cin, clock_out=cout,
                recorded_by=desk,
            )

    types = []
    for name in TASK_NAMES:
        t, _ = TaskType.objects.get_or_create(branch=branch, name=name,
                                              defaults={"description": f"Daily {name.lower()} duties"})
        types.append(t)
    for day in DAYS:
        for _ in range(random.randint(1, 3)):
            ttype = random.choice(types)
            done = day < TODAY and random.random() < 0.88
            ta = TaskAssignment.objects.create(
                branch=branch, task_type=ttype, employee=random.choice(staff),
                date=day, start=dtime(random.choice([7, 8, 9]), 0),
                end=dtime(random.choice([15, 16, 17]), 0),
                status="done" if done else random.choice(
                    ["pending", "in_progress", "done"] if day == TODAY else ["pending", "cancelled"]),
                note="" if random.random() < 0.8 else random.choice(
                    ["Priority rooms first", "VIP guest arriving", "Stock running low", "Deep clean required"]),
                assigned_by=desk,
                completed_at=(at(day, 16) if done else None))
            TaskAssignment.objects.filter(pk=ta.pk).update(created_at=at(day - timedelta(days=1), 18))

    # Payroll — last month paid, this month drafted. `one_payslip_per_month`
    # is a global (employee, period) unique, so a shared employee only gets
    # payslips under the first branch that seeds them.
    first_this = TODAY.replace(day=1)
    first_last = (first_this - timedelta(days=1)).replace(day=1)
    for emp in staff:
        if ("payroll", emp.pk) in hr_done:
            continue
        hr_done.add(("payroll", emp.pk))
        basic = Decimal(80000 if emp.role == "branch_manager"
                        else 45000 if emp.role == "branch_receptionist" else 34000)
        PayrollEntry.objects.create(
            employee=emp, period=first_last, basic_salary=basic,
            allowances=money(3000, 9000), deductions=money(1500, 5000),
            status="paid", paid_at=at(first_last + timedelta(days=27), 14))
        PayrollEntry.objects.create(
            employee=emp, period=first_this, basic_salary=basic,
            allowances=money(3000, 9000), deductions=money(1500, 5000), status="draft")

    # A couple of leave requests for flavour.
    emp = random.choice(staff)
    LeaveRequest.objects.create(
        employee=emp, leave_type="annual",
        start_date=TODAY + timedelta(days=14), end_date=TODAY + timedelta(days=18),
        reason="Family matter", status="pending")
    LeaveRequest.objects.create(
        employee=random.choice(staff), leave_type=random.choice(["sick", "compassionate"]),
        start_date=START + timedelta(days=20), end_date=START + timedelta(days=22),
        reason="", status="approved", decided_by=desk,
        decided_at=at(START + timedelta(days=18), 10))


def main():
    print("Wiping transactional data …")
    with transaction.atomic():
        wipe()

        hr_done = set()
        name_pool = iter(MEMBER_POOL)

        for branch in Branch.objects.all().order_by("id"):
            # Members only — desk accounts (reception_of set) are sign-ins, not
            # actors: nothing may file under them or the staff filter hides it.
            staff = ensure_members(branch, name_pool)
            ensure_room_commissions(branch)
            staff.sort(key=lambda u: {"branch_receptionist": 0, "branch_manager": 1}.get(u.role, 2))
            rooms = list(Room.objects.filter(branch=branch, status="active"))
            busy = {r.id: [] for r in rooms}
            print(f"\n{branch.name}: {len(rooms)} rooms, staff: "
                  + ", ".join(u.get_full_name() or u.email for u in staff))

            bookings, payments = seed_bookings(branch, staff, rooms, busy)
            sessions = seed_tills(branch, staff, payments)
            seed_spend(branch, staff, sessions)
            seed_kiosk(branch, staff, sessions)
            seed_activities(branch, staff, sessions)
            seed_referrals_vouchers(branch, staff, sessions, bookings)
            seed_corrections(branch, staff)
            seed_client_records(branch, staff, bookings)
            seed_kra(branch)
            seed_tickets(branch, staff, rooms)
            seed_hr(branch, staff, hr_done)
            print(f"  {len(bookings)} bookings · {len(payments)} payments")

    print("\nDone — seeded:", {
        "bookings": Booking.objects.count(),
        "payments": BookingPayment.objects.count(),
        "prepayments": BookingPayment.objects.filter(prepayment=True).count(),
        "credit check-outs": Booking.objects.filter(status=Booking.Status.CREDIT).count(),
        "day rests": Booking.objects.filter(kind=Booking.Kind.DAY_REST).count(),
        "companions": BookingGuest.objects.count(),
        "package sales": BookingPackage.objects.count(),
        "referrals": Referral.objects.count(),
        "vouchers": Voucher.objects.count(),
        "corrections": BookingPaymentCorrection.objects.count(),
        "tills": TillSession.objects.count(),
        "drawings": TillDrawing.objects.count(),
        "expenses": Expense.objects.count(),
        "purchases": StockPurchase.objects.count(),
        "kiosk items": KioskItem.objects.count(),
        "kiosk receipts": KioskReceipt.objects.count(),
        "kiosk purchases": KioskPurchase.objects.count(),
        "kiosk movements": KioskMovement.objects.count(),
        "kra codes": KraCode.objects.count(),
        "room activities": RoomActivity.objects.count(),
        "suspensions": ClientSuspension.objects.count(),
        "clear requests": ClientClearRequest.objects.count(),
        "credit transfers": CreditTransfer.objects.count(),
        "suppliers": Supplier.objects.count(),
        "tickets": Ticket.objects.count(),
        "attendance": Attendance.objects.count(),
        "tasks": TaskAssignment.objects.count(),
        "payroll": PayrollEntry.objects.count(),
        "leave": LeaveRequest.objects.count(),
    })


if __name__ == "__main__":
    main()
