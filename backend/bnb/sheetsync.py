"""Google Sheets mirror — pushes a full snapshot of a branch's register
(bookings, guests, clients and money) to the branch's own spreadsheet through
a Google Apps Script web app.

How it fits together: every write to a watched model flags the branch's
`BranchSettings` row dirty (after the transaction commits) and schedules a
debounced push on a short timer, so a burst of desk activity folds into one
push. The push POSTs the whole snapshot — each tab is rewritten wholesale on
the Sheet side, which keeps the mirror right after edits and deletes without
any per-row bookkeeping. A failed push stays dirty and retries on a slower
timer; `manage.py sync_sheets` flushes anything still pending, e.g. after the
server was off.
"""

import json
import re
import threading
import time
import urllib.error
import urllib.request
from collections import defaultdict
from decimal import Decimal

from django.db import models as dj_models
from django.db import transaction
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver
from django.utils import timezone

from .models import (
    Booking,
    BookingGuest,
    BookingPackage,
    BookingPayment,
    BookingPaymentCorrection,
    BranchSettings,
    ClientClearRequest,
    ClientSuspension,
    Expense,
    KioskItem,
    KioskMovement,
    KioskPurchase,
    KioskReceipt,
    Referral,
    Room,
    RoomActivity,
    StockPurchase,
    TillDrawing,
    TillSession,
    Voucher,
)

DEBOUNCE_SECONDS = 45   # a change waits this long so bursts fold into one push
RETRY_SECONDS = 300     # a failed push retries on this slower cadence
PUSH_TIMEOUT = 90       # Apps Script writes several tabs — allow it a while

_timers: dict[int, threading.Timer] = {}
_timers_lock = threading.Lock()
_push_locks: dict[int, threading.Lock] = defaultdict(threading.Lock)

# Whether a branch has sync switched on and an Apps Script URL — cached a
# minute so a branch without sync doesn't pay a BranchSettings UPDATE
# roundtrip on every watched-model save. `_settings_saved` drops the entry
# when the config is saved, so enabling it still pushes right away.
_SYNC_FLAG_TTL = 60
_sync_flag: dict[int, tuple[float, bool]] = {}


# ── dirty marking + scheduling ────────────────────────────────────────────


def _branch_id_of(instance):
    """Resolve the branch a changed row belongs to — most watched models carry
    `branch_id` directly; the few reached through a parent resolve it with one
    indexed lookup."""
    branch_id = getattr(instance, "branch_id", None)
    if branch_id is not None:
        return branch_id
    if isinstance(instance, (BookingGuest, BookingPackage, BookingPayment)):
        return Booking.objects.filter(pk=instance.booking_id).values_list("branch_id", flat=True).first()
    if isinstance(instance, BookingPaymentCorrection):
        return Booking.objects.filter(payments=instance.payment_id).values_list("branch_id", flat=True).first()
    if isinstance(instance, TillDrawing):
        return TillSession.objects.filter(pk=instance.session_id).values_list("branch_id", flat=True).first()
    if isinstance(instance, KioskMovement):
        return KioskItem.objects.filter(pk=instance.item_id).values_list("branch_id", flat=True).first()
    return None


def mark_branch_dirty(branch_id):
    """Flag a branch for a push and schedule it — called from `on_commit`, so
    the data the mirror reads is already settled."""
    if not branch_id:
        return
    hit = _sync_flag.get(branch_id)
    if hit and not hit[1] and time.monotonic() - hit[0] < _SYNC_FLAG_TTL:
        return  # known unsynced — the UPDATE below can't mark anything
    marked = BranchSettings.objects.filter(
        branch_id=branch_id, sheet_sync_enabled=True
    ).exclude(sheet_webapp_url="").update(sheet_dirty=True, sheet_dirty_at=timezone.now())
    _sync_flag[branch_id] = (time.monotonic(), bool(marked))
    if marked:
        _schedule(branch_id, DEBOUNCE_SECONDS)


def _schedule(branch_id, delay):
    """One pending timer per branch — marks landing while it's armed just stay
    dirty and ride the same push."""
    with _timers_lock:
        timer = _timers.get(branch_id)
        if timer and timer.is_alive():
            return
        timer = threading.Timer(delay, flush_branch, args=(branch_id,))
        timer.daemon = True
        _timers[branch_id] = timer
        timer.start()


WATCHED = (
    Booking, BookingGuest, BookingPackage, BookingPayment, BookingPaymentCorrection,
    Expense, StockPurchase, TillSession, TillDrawing,
    KioskItem, KioskReceipt, KioskPurchase, KioskMovement,
    ClientSuspension, ClientClearRequest, Voucher, Referral,
    Room, RoomActivity,
)


def _make_watcher(sender):
    def _watch(instance, **kwargs):
        branch_id = _branch_id_of(instance)
        if branch_id:
            transaction.on_commit(lambda: mark_branch_dirty(branch_id))
    return _watch


for _model in WATCHED:
    _watcher = _make_watcher(_model)
    post_save.connect(_watcher, sender=_model, dispatch_uid=f"sheetsync-save-{_model._meta.label_lower}")
    post_delete.connect(_watcher, sender=_model, dispatch_uid=f"sheetsync-del-{_model._meta.label_lower}")


@receiver(post_save, sender=BranchSettings, dispatch_uid="sheetsync-settings")
def _settings_saved(sender, instance, **kwargs):
    """Saving the sync config (e.g. first enabling it) pushes right away — the
    dirty write itself goes through `.update()`, so no recursion."""
    _sync_flag.pop(instance.branch_id, None)
    if instance.sheet_sync_enabled and instance.sheet_webapp_url:
        transaction.on_commit(lambda: mark_branch_dirty(instance.branch_id))


# ── the push ──────────────────────────────────────────────────────────────


def flush_branch(branch_id):
    """Push the branch's snapshot to its Sheet now. Returns True on success.
    Serialized per branch so a manual 'Sync now' can't race a scheduled push."""
    settings_obj = (
        BranchSettings.objects.filter(branch_id=branch_id, sheet_sync_enabled=True)
        .exclude(sheet_webapp_url="")
        .select_related("branch")
        .first()
    )
    if settings_obj is None:
        return False
    # Changes committed after this moment belong to the next push — the flag
    # is only cleared when its mark is older, so mid-push edits never get lost.
    snapshot = settings_obj.sheet_dirty_at or timezone.now()
    with _push_locks[branch_id]:
        try:
            ok, error = _post(settings_obj.sheet_webapp_url, build_payload(settings_obj.branch))
        except Exception as exc:  # a sync failure must never break the caller
            ok, error = False, str(exc)[:240]
        now = timezone.now()
        if ok:
            cleared = BranchSettings.objects.filter(pk=settings_obj.pk).filter(
                dj_models.Q(sheet_dirty_at__lte=snapshot) | dj_models.Q(sheet_dirty_at__isnull=True)
            ).update(sheet_dirty=False, sheet_last_synced_at=now, sheet_last_error="")
            if not cleared:
                _schedule(branch_id, DEBOUNCE_SECONDS)  # newer change mid-push
        else:
            BranchSettings.objects.filter(pk=settings_obj.pk).update(sheet_last_error=(error or "Push failed.")[:255])
            _schedule(branch_id, RETRY_SECONDS)
        return ok


def _post(url, payload):
    data = json.dumps(payload).encode()
    request = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=PUSH_TIMEOUT) as response:
            body = json.loads(response.read().decode() or "{}")
    except urllib.error.HTTPError as exc:
        body = {}
        try:
            body = json.loads(exc.read().decode() or "{}")
        except Exception:
            pass
        return False, body.get("error") or f"Web app answered HTTP {exc.code}."
    except urllib.error.URLError as exc:
        return False, f"Can't reach the web app — {exc.reason}."
    if body.get("ok"):
        return True, ""
    return False, body.get("error") or "The web app didn't confirm the write."


def extract_sheet_id(value):
    """Accept a full Google Sheet link or a bare spreadsheet ID."""
    match = re.search(r"/spreadsheets/d/([a-zA-Z0-9-_]+)", value or "")
    return match.group(1) if match else (value or "").strip()


# ── snapshot ──────────────────────────────────────────────────────────────


def _dt(value):
    return timezone.localtime(value).strftime("%Y-%m-%d %H:%M") if value else None


def _num(value):
    return float(value) if isinstance(value, Decimal) else value


def _who(user):
    return (user.get_full_name() or user.email) if user else ""


def _tab(headers, rows):
    return {"headers": headers, "rows": rows}


def build_payload(branch):
    # The settings row is created lazily — build off a bare instance when the
    # branch has none yet (the mirror's token/url checks already gate pushes).
    settings_obj = getattr(branch, "settings", None) or BranchSettings(branch=branch)
    bookings = list(
        Booking.objects.filter(branch=branch)
        .select_related("branch", "branch__settings", "room", "created_by")
        .prefetch_related("companions__room", "extra_packages", "payments__companion")
        .order_by("-start")
    )
    return {
        "token": settings_obj.sheet_token,
        "spreadsheet_id": extract_sheet_id(settings_obj.sheet_url),
        "branch": {"id": branch.id, "name": branch.name},
        "synced_at": timezone.localtime().strftime("%Y-%m-%d %H:%M:%S"),
        "sheets": {
            "Bookings": _tab(BOOKING_HEADERS, _booking_rows(bookings)),
            "Guests": _tab(GUEST_HEADERS, _guest_rows(bookings)),
            "Clients": _tab(CLIENT_HEADERS, _client_rows(branch, bookings)),
            "Payments": _tab(PAYMENT_HEADERS, _payment_rows(bookings)),
            "Expenses": _tab(EXPENSE_HEADERS, _expense_rows(branch)),
            "Stock Purchases": _tab(STOCK_HEADERS, _stock_rows(branch)),
            "Till Sessions": _tab(TILL_HEADERS, _till_rows(branch)),
            "Till Drawings": _tab(DRAWING_HEADERS, _drawing_rows(branch)),
            "Kiosk Sales": _tab(KIOSK_SALE_HEADERS, _kiosk_sale_rows(branch)),
            "Kiosk Purchases": _tab(KIOSK_PURCHASE_HEADERS, _kiosk_purchase_rows(branch)),
        },
    }


BOOKING_HEADERS = [
    "Booking #", "Room", "Kind", "Status", "Guest", "Phone", "Email",
    "ID type", "ID number", "Nationality", "Guests", "Check-in", "Check-out",
    "Left at", "Rate", "Deposit", "Bill", "Paid", "Due", "Held",
    "Tax reference", "Client key", "Taken by", "Recorded",
]


def _booking_rows(bookings):
    return [
        [
            b.pk,
            b.room.name if b.room_id else "not allocated",
            b.get_kind_display(),
            b.get_status_display(),
            b.guest_name,
            b.guest_phone,
            b.guest_email,
            b.get_guest_id_type_display() if b.guest_id_type else "",
            b.guest_id_number,
            b.guest_nationality,
            b.guests,
            _dt(b.start),
            _dt(b.end),
            _dt(b.actual_end),
            _num(b.rate),
            _num(b.deposit),
            _num(b.bill_total),
            _num(b.paid_total),
            _num(b.due_total),
            _num(b.held_total),
            b.tax_reference,
            b.client_key,
            _who(b.created_by),
            _dt(b.created_at),
        ]
        for b in bookings
    ]


GUEST_HEADERS = [
    "Booking #", "Role", "Name", "Phone", "Email", "ID type", "ID number",
    "Nationality", "Room", "Check-in", "Check-out", "Notes", "Client key",
]


def _guest_rows(bookings):
    rows = []
    for b in bookings:
        rows.append([
            b.pk, "Primary", b.guest_name, b.guest_phone, b.guest_email,
            b.get_guest_id_type_display() if b.guest_id_type else "",
            b.guest_id_number, b.guest_nationality,
            b.room.name if b.room_id else "not allocated",
            _dt(b.start), _dt(b.end), b.guest_notes, b.client_key,
        ])
        for c in b.companions.all():
            rows.append([
                b.pk, "Companion", c.name, c.phone, c.email,
                c.get_id_type_display() if c.id_type else "",
                c.id_number, c.nationality,
                c.room.name if c.room_id else (b.room.name if b.room_id else "not allocated"),
                _dt(c.start or b.start), _dt(c.end or b.end), c.notes, b.client_key,
            ])
    return rows


CLIENT_HEADERS = [
    "Client", "Phone", "Email", "ID number", "Nationality", "Bookings",
    "Stays", "Nights", "Billed", "Paid", "Due", "Held", "Credit", "Status",
    "Suspended", "Last visit", "Client since",
]


def _client_rows(branch, bookings):
    """The same per-client rollup the Clients page shows — regrouped in Python
    off the prefetched bookings so the mirror needs no second table scan."""
    clients = {}
    for b in bookings:
        c = clients.setdefault(b.client_key, {
            "name": b.guest_name, "phone": b.guest_phone, "email": b.guest_email,
            "id_number": b.guest_id_number, "nationality": b.guest_nationality,
            "bookings": 0, "stays": 0, "nights": 0,
            "billed": Decimal(0), "paid": Decimal(0), "due": Decimal(0), "held": Decimal(0),
            "last_visit": b.start, "since": b.created_at,
            "in_house": False, "credit": False, "reserved": False,
        })
        live = b.status != Booking.Status.CANCELLED
        c["bookings"] += 1
        c["stays"] += 1 if live else 0
        if live and b.kind != Booking.Kind.DAY_REST:
            c["nights"] += b.billed_nights
        if live:
            c["billed"] += b.bill_total
            c["paid"] += b.paid_total
            c["due"] += b.due_total
            c["held"] += b.held_total
        c["last_visit"] = max(c["last_visit"], b.start)
        c["since"] = min(c["since"], b.created_at)
        # The newest booking (rows come newest-first) wins the contact fields.
        if b.start == c["last_visit"]:
            c.update(name=b.guest_name, phone=b.guest_phone, email=b.guest_email,
                     id_number=b.guest_id_number, nationality=b.guest_nationality)
        c["in_house"] |= b.status == Booking.Status.OCCUPIED
        c["credit"] |= b.status == Booking.Status.CREDIT
        c["reserved"] |= b.status == Booking.Status.RESERVED
    keys = list(clients)
    suspensions = dict(
        ClientSuspension.objects.filter(branch=branch, key__in=keys).values_list("key", "reason")
    )
    credits = {
        row["key"]: row["s"]
        for row in Voucher.objects.filter(branch=branch, key__in=keys, redeemed_at__isnull=True)
        .values("key").annotate(s=dj_models.Sum("amount"))
    }
    rows = []
    for key, c in sorted(clients.items(), key=lambda item: item[1]["last_visit"], reverse=True):
        status = "In house" if c["in_house"] else "Out on credit" if c["credit"] else "Reserved" if c["reserved"] else ""
        rows.append([
            c["name"], c["phone"], c["email"], c["id_number"], c["nationality"],
            c["bookings"], c["stays"], c["nights"],
            _num(c["billed"]), _num(c["paid"]), _num(c["due"]), _num(c["held"]),
            _num(credits.get(key)), status, suspensions.get(key) or "",
            _dt(c["last_visit"]), _dt(c["since"]),
        ])
    return rows


PAYMENT_HEADERS = [
    "Receipt", "Booking #", "Guest", "Paid by", "Amount", "Method",
    "Reference", "Note", "Prepayment", "Paid at", "Recorded",
]


def _payment_rows(bookings):
    # Nulled payments stay on the booking's ledger for audit but count as no
    # money — the mirror lists money, so they drop off it.
    rows = [
        [
            p.receipt_number, b.pk, b.guest_name,
            p.companion.name if p.companion_id else b.guest_name,
            _num(p.amount), p.get_method_display(), p.reference, p.note,
            "yes" if p.prepayment else "", _dt(p.paid_at), _dt(p.created_at),
        ]
        for b in bookings
        for p in b.payments.all()
        if p.voided_at is None
    ]
    rows.sort(key=lambda r: r[10] or "", reverse=True)
    return rows


EXPENSE_HEADERS = [
    "Recorded", "Category", "Expense", "Amount", "Method", "Paid to",
    "Phone", "Status", "Till session", "Logged by",
]


def _expense_rows(branch):
    return [
        [
            _dt(e.created_at), e.get_category_display(), e.name, _num(e.amount),
            e.get_method_display() if e.method else "",
            e.supplier_name, e.supplier_phone, e.get_payment_status_display(),
            e.session_id, _who(e.created_by),
        ]
        for e in Expense.objects.filter(branch=branch).select_related("created_by")
    ]


STOCK_HEADERS = [
    "Recorded", "Supplier", "Phone", "Item", "Qty", "Unit price", "Total",
    "Status", "Till session", "Logged by",
]


def _stock_rows(branch):
    return [
        [
            _dt(s.created_at), s.supplier_name, s.supplier_phone, s.item,
            s.quantity, _num(s.unit_price), _num(s.unit_price * s.quantity),
            s.get_payment_status_display(), s.session_id, _who(s.created_by),
        ]
        for s in StockPurchase.objects.filter(branch=branch).select_related("created_by")
    ]


TILL_HEADERS = [
    "Session #", "State", "Opened", "Opened by", "Cash float", "M-Pesa float",
    "Card float", "Closed", "Closed by", "Cash counted", "M-Pesa counted",
    "Card counted", "Opening note", "Closing note",
]


def _till_rows(branch):
    return [
        [
            s.pk, "closed" if s.closed_at else "open",
            _dt(s.opened_at), _who(s.opened_by),
            _num(s.opening_float), _num(s.opening_mpesa), _num(s.opening_card),
            _dt(s.closed_at), _who(s.closed_by),
            _num(s.closing_count), _num(s.closing_mpesa), _num(s.closing_card),
            s.note, s.closing_note,
        ]
        for s in TillSession.objects.filter(branch=branch).select_related("opened_by", "closed_by")
    ]


DRAWING_HEADERS = ["Session #", "Time", "Method", "Amount", "Reason", "Given to", "Drawn by"]


def _drawing_rows(branch):
    return [
        [
            d.session_id, _dt(d.created_at), d.get_method_display(), _num(d.amount),
            d.reason, d.given_to, _who(d.created_by),
        ]
        for d in TillDrawing.objects.filter(session__branch=branch).select_related("created_by")
    ]


KIOSK_SALE_HEADERS = ["Receipt", "Time", "Method", "Items", "Total", "Note", "Sold by"]


def _kiosk_sale_rows(branch):
    return [
        [
            r.number, _dt(r.created_at), r.get_method_display(),
            ", ".join(f"{line.item.name} ×{line.quantity}" for line in r.lines.all()),
            _num(r.total), r.note, _who(r.created_by),
        ]
        for r in KioskReceipt.objects.filter(branch=branch)
        .select_related("created_by").prefetch_related("lines__item")
    ]


KIOSK_PURCHASE_HEADERS = [
    "Purchase", "Time", "Supplier", "Phone", "Items", "Total", "Paid",
    "Status", "Note", "Logged by",
]


def _kiosk_purchase_rows(branch):
    return [
        [
            p.number, _dt(p.created_at), p.supplier_name, p.supplier_phone,
            ", ".join(f"{line.item.name} ×{line.quantity}" for line in p.lines.all()),
            _num(p.total), _num(p.amount_paid), p.get_payment_status_display(),
            p.note, _who(p.created_by),
        ]
        for p in KioskPurchase.objects.filter(branch=branch)
        .select_related("created_by").prefetch_related("lines__item")
    ]
