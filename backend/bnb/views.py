from bisect import bisect_left
from collections import defaultdict
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
from math import ceil
from urllib.parse import unquote

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.http import JsonResponse
from django.db.models import Case, Count, DecimalField, ExpressionWrapper, F, Func, IntegerField, Max, Min, OuterRef, Prefetch, Q, Subquery, Sum, Value, When
from django.db.models.functions import Ceil, Coalesce, Greatest
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_date, parse_datetime
from rest_framework import mixins, parsers, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import User, six_digit_code
from hr.models import Attendance

from .models import Booking, BookingGuest, BookingPackage, BookingPayment, BookingPaymentCorrection, Branch, ClientClearRequest, ClientSuspension, CreditTransfer, Expense, ExtraPackage, KioskItem, KioskMovement, KioskPurchase, KioskReceipt, KraCode, Referral, Room, RoomActivity, StockPurchase, Supplier, Ticket, TicketAttachment, TicketItem, TillDrawing, TillSession, Voucher
from .permissions import BNB_ROLES, CHAIN_VIEW_ROLES, CanManageAccounts, CanManageBookings, CanManageBranchProfile, CanManageKioskItems, CanManagePackages, CanManageRooms, CanManageTickets, CanSellKiosk, IsBnBStaff
from .serializers import AddPackageSerializer, BookingSerializer, BranchProfileSerializer, BranchSerializer, CancelBookingSerializer, CheckinBookingSerializer, CheckoutBookingSerializer, ClientProfileSerializer, ConvertStaySerializer, ExpenseSerializer, ExtraPackageSerializer, KioskItemSerializer, KioskMovementSerializer, KioskMoveSerializer, KioskPurchaseSerializer, KioskReceiptSerializer, KraCodeWriteSerializer, PayBookingSerializer, PaymentEditSerializer, PaymentVoidSerializer, ProceedBookingSerializer, ReferralPayoutSerializer, ReferralSerializer, RoomActivitySerializer, RoomChangeSerializer, RoomSerializer, StockPurchaseSerializer, SupplierSerializer, TicketSerializer, TillCloseSerializer, TillDrawingSerializer, TillSessionSerializer, _approve_desk_activity, _clear_prefetch, _client_key_of, _correction_dict, _kracode_dict, _lock_rooms, _room_clash, _staff_approver, _withdrawal_as_cash

MAX_LIST_LIMIT = 500


def _desk_actor(request, branch, *, required=True, everyone=False):
    """The staff member the request's `staff_code` approves this write as —
    the record files under their name, inside the till session open when it
    lands, so a shared front-desk account never masks who actually did the
    work. On the front desk itself only a receptionist's code approves — the
    shared account can't file work under another role. Falls back to the
    caller when no code was needed. `required=False`
    is for writes that belong to the day itself (the till's opening): the
    desk isn't asked for a code, though one sent still names the member.
    `everyone` demands the code from every account — rewrites of the money
    ledger ask whoever's signed in to name the member doing the edit."""
    data = request.data
    code = ""
    if isinstance(data, list):
        code = data[0].get("staff_code") if data else ""
    elif isinstance(data, dict):
        code = data.get("staff_code")
    return _approve_desk_activity(request.user, code, branch, required=required, everyone=everyone) or request.user


def _clock_actor(request, branch):
    """The member a clock action (till open/close) is confirmed as — clocking
    in or out is a named act, so a staff code is always asked for on the front
    desk: a shared desk account must key the on-shift member's, a personal
    receptionist keys a member's (normally their own). Other roles — a manager
    ending the day — may act without one."""
    user = request.user
    if getattr(user, "reception_of_id", None):
        return _desk_actor(request, branch)
    if user.role == User.Role.BRANCH_RECEPTIONIST:
        data = request.data
        code = data.get("staff_code") if isinstance(data, dict) else ""
        if not (code or "").strip():
            raise serializers.ValidationError({"staff_code": "Enter your 6-digit staff code to confirm."})
        return _staff_approver(code, branch)
    return _desk_actor(request, branch, required=False)


def _limit(request, qs):
    """`?limit=N` caps a list at the newest N rows (server-side cap 500) so boards
    can ask for a bounded slice instead of the whole table."""
    raw = request.query_params.get("limit")
    if not raw:
        return qs
    try:
        n = int(raw)
    except ValueError:
        raise serializers.ValidationError({"limit": "Send a whole number."})
    return qs[: max(1, min(n, MAX_LIST_LIMIT))]


_MONEY = DecimalField(max_digits=14, decimal_places=2)


def _parse_dt(raw):
    """An ISO datetime or date; bare dates land at local midnight."""
    if not raw:
        return None
    dt = parse_datetime(raw)
    if dt is None:
        d = parse_date(raw)
        if d is None:
            raise serializers.ValidationError({"from": "Send ISO dates or datetimes."})
        return timezone.make_aware(datetime(d.year, d.month, d.day))
    return timezone.make_aware(dt) if timezone.is_naive(dt) else dt


def _range(request, qs, field):
    """`?from`/`?to` bound `<field>` to a window — report pages pass their
    period instead of pulling the whole table and filtering client-side."""
    params = request.query_params
    if frm := _parse_dt(params.get("from")):
        qs = qs.filter(**{f"{field}__gte": frm})
    if to := _parse_dt(params.get("to")):
        qs = qs.filter(**{f"{field}__lte": to})
    return qs


def _booking_nights():
    """`max(1, ceil(seconds/86400))` — the serializer's `nights` as a SQL expression."""
    seconds = Func(
        F("start"), F("end"),
        function="TIMESTAMPDIFF",
        template="%(function)s(SECOND, %(expressions)s)",
        output_field=IntegerField(),
    )
    return Greatest(Value(1), Ceil(seconds / 86400), output_field=IntegerField())


def _room_charge():
    """A booking's own-room charge for the money rollups — mirrors `bill_total`:
    booked days × the rate settled at the desk (a blank rate falls back to the
    room's listed price — a day rest's flat card, billed once whatever the
    hours). Nights past checkout aren't billed until the stay is extended —
    `n` is the earlier annotation; a roomless reservation charges nothing."""
    listed = Coalesce(
        Case(
            When(
                kind=Booking.Kind.DAY_REST,
                then=Coalesce(F("room__day_rest_price"), F("room__price"), output_field=_MONEY),
            ),
            default=F("room__price"),
            output_field=_MONEY,
        ),
        Value(0),
        output_field=_MONEY,
    )
    booked = Case(
        When(kind=Booking.Kind.DAY_REST, then=Value(1)),
        default=F("n"),
        output_field=IntegerField(),
    )
    # A branch billing listed prices only drops the agreed rate in SQL too —
    # a settings row missing the flag (or absent entirely) reads as off.
    agreed = Case(
        When(
            Q(room__isnull=False)
            & (Q(branch__settings__listed_prices_only=False)
               | Q(branch__settings__listed_prices_only__isnull=True)),
            then=F("rate")),
        default=None,
        output_field=_MONEY,
    )
    return ExpressionWrapper(
        booked * Coalesce(agreed, listed, output_field=_MONEY),
        output_field=_MONEY,
    )


class BranchViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.RetrieveModelMixin,
    mixins.UpdateModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    permission_classes = [IsBnBStaff]
    serializer_class = BranchSerializer
    parser_classes = [parsers.MultiPartParser, parsers.FormParser, parsers.JSONParser]
    queryset = Branch.objects.all()

    @action(detail=False, methods=["get"], url_path="code-check")
    def code_check(self, request):
        """Live availability check — branch codes are unique across branches
        (an employee holding the same code is unrelated)."""
        code = request.query_params.get("code", "")
        try:
            six_digit_code(code)
        except DjangoValidationError as exc:
            return Response({"detail": exc.messages[0]}, status=status.HTTP_400_BAD_REQUEST)
        taken = Branch.objects.filter(code=code).exists()
        return Response({"code": code, "available": not taken})


def _profile_branch(request):
    """Which branch a profile/sync request works on — company roles pick with
    `?branch=<id>`, branch staff always work their own branch."""
    user = request.user
    if user.role in BNB_ROLES:
        branch_id = request.query_params.get("branch")
        if not branch_id:
            raise serializers.ValidationError({"branch": "Pick a branch."})
        branch = Branch.objects.select_related("settings").filter(pk=branch_id).first()
        if branch is None:
            raise NotFound("That branch doesn't exist.")
        return branch
    if user.branch_id is None:
        raise serializers.ValidationError({"detail": "Your account isn't allocated to a branch yet."})
    return user.branch


def _sheet_status(settings_obj):
    return {
        "enabled": bool(settings_obj and settings_obj.sheet_sync_enabled),
        "configured": bool(settings_obj and settings_obj.sheet_webapp_url),
        "dirty": bool(settings_obj and settings_obj.sheet_dirty),
        "last_synced_at": settings_obj.sheet_last_synced_at if settings_obj else None,
        "last_error": settings_obj.sheet_last_error if settings_obj else "",
    }


class BranchProfileView(APIView):
    """The caller's own branch profile — details, payment methods and guest
    messaging. Branch staff read it; the branch manager (and Admin/IT Support)
    edits it. Company roles pass ?branch=<id> to pick which branch."""

    permission_classes = [CanManageBranchProfile]
    parser_classes = [parsers.MultiPartParser, parsers.FormParser, parsers.JSONParser]

    def get(self, request):
        return Response(BranchProfileSerializer(_profile_branch(request)).data)

    def patch(self, request):
        serializer = BranchProfileSerializer(_profile_branch(request), data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        return Response(BranchProfileSerializer(serializer.save()).data)


class ReportApprovalView(APIView):
    """Approval to print, download or share a report — the branch manager keys
    their 6-digit staff code and the response names them for the document's
    APPROVED stamp. A branch account approves against its own branch (a shared
    front desk against the branch it serves); a company role passes
    ?branch=<id> — no branch means any branch manager's code approves.
    Throttled like sign-in so the code can't be brute-forced."""

    throttle_scope = "auth"

    def post(self, request):
        user = request.user
        if not (user and user.is_authenticated and user.can_sign_in):
            raise PermissionDenied("Only signed-in staff can request a report approval.")
        code = (request.data.get("code") or "").strip()
        try:
            six_digit_code(code)
        except DjangoValidationError as exc:
            raise serializers.ValidationError({"code": exc.messages[0]})
        if user.branch_id or user.reception_of_id:
            branch = user.branch or user.reception_of
        else:
            branch_id = request.query_params.get("branch")
            branch = get_object_or_404(Branch, pk=branch_id) if branch_id else None
        approver = _staff_approver(code, branch, roles={User.Role.BRANCH_MANAGER}, field="code")
        stamp_branch = branch or approver.branch
        return Response({
            "approved_by": approver.get_full_name() or approver.code,
            "approved_at": timezone.now().isoformat(),
            "branch_name": stamp_branch.name if stamp_branch else None,
        })


class BranchSheetSyncView(APIView):
    """The branch's Google Sheets mirror — GET reports the push status, POST
    pushes a fresh snapshot right now (the "Sync now" button)."""

    permission_classes = [CanManageBranchProfile]

    def get(self, request):
        return Response(_sheet_status(getattr(_profile_branch(request), "settings", None)))

    def post(self, request):
        branch = _profile_branch(request)
        settings_obj = getattr(branch, "settings", None)
        if not (settings_obj and settings_obj.sheet_sync_enabled):
            raise serializers.ValidationError({"sheet_sync_enabled": "Turn on Google Sheets sync first."})
        if not settings_obj.sheet_webapp_url:
            raise serializers.ValidationError({"sheet_webapp_url": "Paste the Apps Script web app URL first."})
        from .sheetsync import flush_branch
        ok = flush_branch(branch.pk)
        settings_obj.refresh_from_db()
        return Response({"ok": ok, **_sheet_status(settings_obj)})


class RoomViewSet(viewsets.ModelViewSet):
    """Rooms are scoped to the caller's branch; Admin/IT Support see every room.
    Desk roles (manager/receptionist) can list every branch's with `?scope=all`
    — the availability board — while every write stays branch-scoped."""

    permission_classes = [CanManageRooms]
    serializer_class = RoomSerializer
    parser_classes = [parsers.MultiPartParser, parsers.FormParser, parsers.JSONParser]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = Room.objects.select_related("branch", "branch__settings").prefetch_related("photos")
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
            return qs
        if self.action == "list" and self.request.query_params.get("scope") == "all" and user.role in CHAIN_VIEW_ROLES:
            # The availability board shows rooms across every branch — list-only,
            # so every write action stays scoped to the caller's own branch.
            return qs
        return qs.filter(branch=user.branch)

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["user_branch"] = self.request.user.branch
        return ctx

    def perform_create(self, serializer):
        user = self.request.user
        branch = serializer.validated_data.get("branch") if user.role in BNB_ROLES else user.branch
        if branch is None:
            detail = "Pick a branch for this room." if user.role in BNB_ROLES else "Your account isn't allocated to a branch yet."
            raise serializers.ValidationError({"branch": detail})
        serializer.save(branch=branch)

    def perform_update(self, serializer):
        # Branch roles can't move a room to another branch.
        if self.request.user.role not in BNB_ROLES:
            serializer.validated_data.pop("branch", None)
        room = serializer.instance
        old_price, old_rest = room.price, room.day_rest_price
        room = serializer.save()
        # Stays the desk never settled a rate for bill at the room's listed
        # price, so re-pricing the card would silently re-bill rooms already
        # sold — every report reading their bill would change under them.
        # Freezing the old card as their agreed rate keeps what was charged;
        # reservations not yet started still track the new price.
        rest_was = old_rest if old_rest is not None else old_price
        rest_now = room.day_rest_price if room.day_rest_price is not None else room.price
        if room.price != old_price:
            room.bookings.filter(rate__isnull=True).exclude(
                Q(status=Booking.Status.RESERVED) | Q(kind=Booking.Kind.DAY_REST)
            ).update(rate=old_price)
            # A companion holding this room keeps the same guarantee.
            BookingGuest.objects.filter(room=room, rate__isnull=True).exclude(
                Q(booking__status=Booking.Status.RESERVED) | Q(booking__kind=Booking.Kind.DAY_REST)
            ).update(rate=old_price)
        if rest_now != rest_was:
            room.bookings.filter(rate__isnull=True, kind=Booking.Kind.DAY_REST).exclude(
                status=Booking.Status.RESERVED
            ).update(rate=rest_was)
            BookingGuest.objects.filter(
                room=room, rate__isnull=True, booking__kind=Booking.Kind.DAY_REST
            ).exclude(booking__status=Booking.Status.RESERVED).update(rate=rest_was)


class RoomActivityViewSet(viewsets.ModelViewSet):
    """Logged room activities (cleaning, repairs, setups…) are scoped to the
    caller's branch; Admin/IT Support see every branch's."""

    permission_classes = [CanManageRooms]
    serializer_class = RoomActivitySerializer
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = RoomActivity.objects.select_related("branch", "created_by").prefetch_related("rooms")
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
            return qs
        return qs.filter(branch=user.branch)

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["user_branch"] = self.request.user.branch
        return ctx

    def perform_create(self, serializer):
        user = self.request.user
        branch = serializer.validated_data.get("branch") if user.role in BNB_ROLES else user.branch
        if branch is None:
            detail = "Pick a branch for this activity." if user.role in BNB_ROLES else "Your account isn't allocated to a branch yet."
            raise serializers.ValidationError({"branch": detail})
        serializer.save(branch=branch, created_by=_desk_actor(self.request, branch))

    def perform_update(self, serializer):
        # Branch roles can't move an activity to another branch.
        if self.request.user.role not in BNB_ROLES:
            serializer.validated_data.pop("branch", None)
        _desk_actor(self.request, serializer.instance.branch)
        serializer.save()

    def perform_destroy(self, instance):
        _desk_actor(self.request, instance.branch)
        instance.delete()


class PackageViewSet(viewsets.ModelViewSet):
    """Extra packages are scoped to the caller's branch; Admin/IT Support see every package."""

    permission_classes = [CanManagePackages]
    serializer_class = ExtraPackageSerializer
    parser_classes = [parsers.MultiPartParser, parsers.FormParser, parsers.JSONParser]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = ExtraPackage.objects.select_related("branch")
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
            return qs
        return qs.filter(branch=user.branch)

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["user_branch"] = self.request.user.branch
        return ctx

    def perform_create(self, serializer):
        user = self.request.user
        branch = serializer.validated_data.get("branch") if user.role in BNB_ROLES else user.branch
        if branch is None:
            detail = "Pick a branch for this package." if user.role in BNB_ROLES else "Your account isn't allocated to a branch yet."
            raise serializers.ValidationError({"branch": detail})
        serializer.save(branch=branch)

    def perform_update(self, serializer):
        # Branch roles can't move a package to another branch.
        if self.request.user.role not in BNB_ROLES:
            serializer.validated_data.pop("branch", None)
        serializer.save()


def _finish_checkout(booking, now, voucher_to=None):
    """Close an occupied stay — an early departure reprices `end` to the
    nights slept (the booked span parks on `pre_checkout_end` for a
    re-check-in to restore), the real leaving time stamps, and the stay
    flags 'credit' when money is still owed. `voucher_to` — (client key,
    name, phone, amount) — parks the held advance as an 'advance' voucher
    on that rollup key."""
    booking.pre_checkout_end = booking.end
    if booking.start < now < booking.end and booking.kind != Booking.Kind.DAY_REST:
        booking.end = now
    booking.actual_end = now
    earned, settled = booking.earned_total, booking.earned_paid
    owing = max(earned - settled, Decimal(0))
    booking.status = Booking.Status.CREDIT if owing > 0 else Booking.Status.COMPLETED
    booking.save(update_fields=["status", "end", "actual_end", "pre_checkout_end", "updated_at"])
    if voucher_to:
        Voucher.objects.create(
            branch=booking.branch,
            booking=booking,
            kind=Voucher.Kind.ADVANCE,
            key=voucher_to[0],
            amount=voucher_to[3],
            guest_name=voucher_to[1],
            guest_phone=voucher_to[2],
        )
    # An early-departure reprice shrinks the bill — if the settled money no
    # longer covers it, the voucher un-matures and payouts made claw back.
    referral = getattr(booking, "referral", None)
    if referral is not None:
        referral.clawback_overpaid()


# A payment request fired twice — a double-tap or a retry on a flaky reply —
# lands the same leg twice seconds apart (the booking's status never moves
# between them, so nothing else catches it). A live row already matching the
# leg inside this window refuses the repeat; a genuinely second payment just
# resubmits after the pause.
_RESUBMIT_WINDOW = timedelta(seconds=8)


def _resubmitted_payment(booking, legs, paid_at=None):
    """The first `legs` entry identical to a live payment just filed on
    `booking` — same companion, method, amount and stored reference is the
    tell of a resubmitted request. Reads inside the caller's booking lock, so
    a concurrent duplicate sees the first request's row once it commits."""
    window = Q(created_at__gte=timezone.now() - _RESUBMIT_WINDOW)
    if paid_at is not None:
        # A backdated filing stamps created_at into the past session's window —
        # out of the time bound above — so the resubmit's tell there is the
        # paid time itself riding the identical row.
        window |= Q(paid_at=paid_at)
    recent = set(
        booking.payments.filter(voided_at__isnull=True).filter(window)
        .values_list("companion_id", "method", "amount", "reference")
    )
    return next(
        (
            leg
            for leg in legs
            if (leg.get("companion"), leg["method"], leg["amount"], leg["reference"]) in recent
        ),
        None,
    )


class BookingViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.RetrieveModelMixin,
    mixins.UpdateModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """Bookings are scoped to the caller's branch; Admin/IT Support see every booking."""

    permission_classes = [CanManageBookings]
    serializer_class = BookingSerializer
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = Booking.objects.select_related("branch", "branch__settings", "room", "created_by", "referral", "referral__redeemed_by").prefetch_related(
            # JOIN the FK hops inside each prefetch — one round-trip apiece
            # instead of a separate query per hop.
            Prefetch("companions", queryset=BookingGuest.objects.select_related("room")),
            Prefetch("payments", queryset=BookingPayment.objects.select_related(
                "companion", "voided_by", "package", "created_by"
            )),
            Prefetch("extra_packages", queryset=BookingPackage.objects.select_related("companion")),
            "vouchers", "referral__payouts",
        )
        params = self.request.query_params
        if user.role in BNB_ROLES:
            if branch := params.get("branch"):
                qs = qs.filter(branch_id=branch)
        elif self.action == "list" and params.get("scope") == "all" and user.role in CHAIN_VIEW_ROLES:
            # Chain-wide reads for the desk — the guest-history client portal and
            # the availability board — list-only, so every write action stays
            # branch-scoped.
            pass
        else:
            qs = qs.filter(branch=user.branch)
        # Filters all roles can use to keep list payloads small: `active` = live
        # bookings only, `status` = comma list, `kind`, `end_from` = stays not yet
        # ended (recent history without the whole table).
        if params.get("active"):
            qs = qs.filter(status__in=Booking.ACTIVE_STATUSES)
        elif statuses := params.get("status"):
            qs = qs.filter(status__in=statuses.split(","))
        if kind := params.get("kind"):
            qs = qs.filter(kind=kind)
        if end_from := params.get("end_from"):
            qs = qs.filter(end__gte=end_from)
        if created_from := _parse_dt(params.get("created_from")):
            qs = qs.filter(created_at__gte=created_from)
        if created_to := _parse_dt(params.get("created_to")):
            qs = qs.filter(created_at__lte=created_to)
        act_from = _parse_dt(params.get("activity_from"))
        act_to = _parse_dt(params.get("activity_to"))
        if act_from or act_to:
            # Report pages fetch the stays "touched" inside their period —
            # overlapping it, or with something dated inside it (the booking
            # itself, a payment, a shop sale, a voucher).
            def dt_window(field):
                bounds = {}
                if act_from:
                    bounds[f"{field}__gte"] = act_from
                if act_to:
                    bounds[f"{field}__lte"] = act_to
                return Q(**bounds)

            touched = (
                dt_window("created_at") | dt_window("payments__created_at") | dt_window("payments__paid_at")
                | dt_window("payments__corrections__created_at")
                | dt_window("extra_packages__created_at") | dt_window("vouchers__created_at")
            )
            overlap = Q(end__gt=act_from) if act_from else Q()
            if act_to:
                overlap &= Q(start__lt=act_to)
            qs = qs.filter(touched | overlap).distinct()
        if room := params.get("room"):
            # Stays on this room — the main guest's booking plus any extra
            # guest allocated the room on a shared booking.
            qs = qs.filter(Q(room_id=room) | Q(companions__room_id=room)).distinct()
        if client := params.get("client"):
            # One client's bookings — the rollup key (e.g. "ph:2547…") the
            # clients directory assigns, stored on the row and indexed.
            qs = qs.filter(client_key=client)
        return _limit(self.request, qs) if self.action == "list" else qs

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["user_branch"] = self.request.user.branch
        return ctx

    def _till_open(self, branch):
        return TillSession.objects.filter(branch=branch, closed_at__isnull=True).exists()

    @staticmethod
    def _till_session(branch, till_id):
        """Resolve a `till` pick — the session money files into instead of the
        till open now. It has to be one of the branch's own sessions."""
        if till_id is None:
            return None
        session = TillSession.objects.filter(pk=till_id, branch=branch).first()
        if session is None:
            raise serializers.ValidationError({"till": "That till session doesn't exist here."})
        return session

    @staticmethod
    def _filing_session(branch, till_id, paid_at):
        """The session a payment files into — the picked till when named; else
        the one whose window held the paid time, re-created when no session
        ran then, so backdated money lands on its own day's report rather
        than the till open now. None only when no till is named and no past
        paid time is given."""
        return BookingViewSet._till_session(branch, till_id) or TillSession.filing_for(branch, paid_at)

    @staticmethod
    def _aimed(branch, row):
        """Whether a money row files into a session without needing the open
        till — it names its till, its paid time sits inside a session's
        window, or the paid time is a past one a day session is re-created
        around. A future paid time still needs the drawer open."""
        if row.get("till") is not None or TillSession.covering(branch, row.get("paid_at")) is not None:
            return True
        paid_at = row.get("paid_at")
        return paid_at is not None and paid_at <= timezone.now()

    @staticmethod
    def _stamp_payments(payments, session, paid_at):
        """File just-created payment rows into the picked till — created_at is
        the stamp the till report buckets on: the paid-at time itself when it
        falls inside the session's window, else the window's nearest edge."""
        if session is None or not payments:
            return
        stamp = session.stamp_inside(paid_at)
        BookingPayment.objects.filter(pk__in=[p.pk for p in payments]).update(created_at=stamp)

    def perform_create(self, serializer):
        user = self.request.user
        branch = serializer.validated_data.get("branch") if user.role in BNB_ROLES else user.branch
        if branch is None:
            detail = "Pick a branch for this booking." if user.role in BNB_ROLES else "Your account isn't allocated to a branch yet."
            raise serializers.ValidationError({"branch": detail})
        # Checking a client in (stay / day rest) needs an open till so the money
        # lands inside a session — unless every money row names the past session
        # it files into. A plain reservation can be taken with the till closed —
        # but a deposit or payment on it can't be collected.
        till_open = self._till_open(branch)
        vd = serializer.validated_data
        money_rows = [p for p in vd.get("payments") or [] if p.get("amount") and p["amount"] > 0]
        # A row is aimed when it names its till — or its paid-at files into a
        # session (covering or re-created): that session takes it without the drawer.
        targeted = bool(money_rows) and all(self._aimed(branch, p) for p in money_rows)
        kind = vd.get("kind", Booking.Kind.RESERVATION)
        if kind != Booking.Kind.RESERVATION and not till_open and not targeted:
            raise serializers.ValidationError({"detail": "The till is closed — open it on the Counter page before registering a client."})
        # Pay-later marker rows move no money — only positive amounts need the till.
        collecting = bool(vd.get("deposit")) or (money_rows and not targeted)
        if collecting and not till_open:
            raise serializers.ValidationError({"detail": "The till is closed — open it on the Counter page before collecting a deposit or payment."})
        # `created_by` carries the staff member whose code approved the
        # activity — the serializer files the payments it writes under them too.
        serializer.save(branch=branch, created_by=_desk_actor(self.request, branch))

    def perform_update(self, serializer):
        # Branch roles can't move a booking to another branch.
        if self.request.user.role not in BNB_ROLES:
            serializer.validated_data.pop("branch", None)
        # New money via PATCH (a bigger deposit or a payments list) also needs an
        # open till — except rows that name the past session they file into.
        vd = serializer.validated_data
        money_rows = [p for p in vd.get("payments") or [] if p.get("amount") and p["amount"] > 0]
        targeted = bool(money_rows) and all(
            self._aimed(serializer.instance.branch, p) for p in money_rows
        )
        collecting = (money_rows and not targeted) or (vd.get("deposit") or 0) > (serializer.instance.deposit or 0)
        if collecting and not self._till_open(serializer.instance.branch):
            raise serializers.ValidationError({"detail": "The till is closed — open it on the Counter page before collecting a deposit or payment."})
        # `created_by` names who approved the payments the update writes — the
        # booking row's own stamp stays as first filed.
        serializer.save(created_by=_desk_actor(self.request, serializer.instance.branch))

    def perform_destroy(self, instance):
        _desk_actor(self.request, instance.branch)
        instance.delete()

    def _transition(self, request, allowed, new_status):
        # Lock the row so a check-in and a cancel hitting at once can't both succeed.
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            if booking.status not in allowed:
                raise serializers.ValidationError({"detail": f"This booking is {booking.get_status_display().lower()}."})
            booking.status = new_status
            booking.save(update_fields=["status", "updated_at"])
        return Response(self.get_serializer(booking).data)

    @action(detail=True, methods=["post"])
    def checkin(self, request, pk=None):
        """A reservation's guest arrived — the room is now occupied. `amount`
        and `method` collect money in the same call (an open till is needed,
        like every payment) — `payments` splits it across two channels; a
        `later` method leaves a pay-later marker and a blank body checks the
        guest in with the whole bill still due."""
        ser = CheckinBookingSerializer(data=request.data or {})
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        method = vd.get("method")
        amount = vd.get("amount") or Decimal(0)
        # A split (`payments`) hands over two ready-made legs; otherwise the
        # single method/amount pair is the one leg — 'later' a zero marker.
        legs = vd.get("payments")
        if legs is None:
            legs = ([{"amount": Decimal(0) if method == "later" else amount,
                      "method": method, "reference": vd.get("reference")}] if method else [])
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch)
            if booking.room_id is None:
                raise serializers.ValidationError(
                    {"detail": "This reservation has no room yet — allocate one before checking in."}
                )
            if booking.status != Booking.Status.RESERVED:
                raise serializers.ValidationError(
                    {"detail": f"This booking is {booking.get_status_display().lower()}."}
                )
            # Collecting money lands inside a till session, like every other
            # payment — a `till` pick files it into a named past session; an
            # unpicked backdated paid-at files into the session that held it.
            till = self._filing_session(booking.branch, vd.get("till"), vd.get("paid_at"))
            if till is None and any(leg["method"] != "later" for leg in legs) and not self._till_open(booking.branch):
                raise serializers.ValidationError(
                    {"detail": "The till is closed — open it on the Counter page first."}
                )
            booking.status = Booking.Status.OCCUPIED
            booking.save(update_fields=["status", "updated_at"])
            made = [
                BookingPayment.objects.create(
                    booking=booking,
                    amount=leg["amount"],
                    method=leg["method"],
                    reference=(leg.get("reference") or "").strip() or (
                        "Pays later" if leg["method"] == "later" else "Check-in payment"),
                    note=(vd.get("note") or "").strip(),
                    paid_at=vd.get("paid_at"),
                    created_by=actor,
                )
                for leg in legs
            ]
            self._stamp_payments(made, till, vd.get("paid_at"))
            # A collected payment matures the referral's commission too.
            referral = getattr(booking, "referral", None)
            payout = referral.auto_settle(created_by=actor) if referral else None

        _clear_prefetch(booking)
        applied = {}
        if made:
            applied["method"] = made[0].method
            applied["amount"] = str(sum(p.amount for p in made))
            applied["receipt"] = made[0].receipt_number
            if len(made) > 1:
                applied["payments"] = [
                    {"method": p.method, "amount": str(p.amount), "receipt": p.receipt_number}
                    for p in made
                ]
        if payout:
            applied["commission_paid"] = str(payout.amount)
        return Response({"booking": self.get_serializer(booking).data, "applied": applied})

    @action(detail=True, methods=["post"])
    def checkout(self, request, pk=None):
        """The guest left — the stay ends and the room frees up. An early
        departure reprices the bill to the nights slept, so money paid ahead
        of them is an advance held: `settle` decides what happens to it —
        'refund' hands it back through a channel (the till must be open); the
        default 'keep' holds it as client credit — an 'advance' voucher on
        their rollup key they redeem on a future check-in; 'transfer'
        instead offers the held advance to another client — the stay stays
        in house until they accept (the checkout then lands the voucher on
        their key) or decline (the giver keeps their stay and their money).
        A guest still owing on the repriced bill checks out `credit` instead
        of `completed`, so clients who left with a balance are easy to tell
        apart; a later payment settles it back to completed."""
        ser = CheckoutBookingSerializer(data=request.data or {})
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch)
            if booking.status != Booking.Status.OCCUPIED:
                raise serializers.ValidationError(
                    {"detail": f"This booking is {booking.get_status_display().lower()} — only a stay in house checks out."}
                )
            now = timezone.now()
            # Settle against the bill as it stands once the stay closes —
            # an early departure repriced to the nights slept; `held` is the
            # advance that releases, net of money vouchers already carried off.
            earned, settled, held = booking.settle_at(now)
            settle = vd.get("settle") or "keep"
            if held > 0 and settle == "transfer":
                # Offer the advance to another client — nothing moves yet: the
                # stay stays in house until the receiver accepts, and a decline
                # leaves the giver in house with their money untouched.
                key = (vd.get("transfer") or "").strip()
                own = _client_key_of(
                    booking.guest_name, booking.guest_phone,
                    booking.guest_email, booking.guest_id_number)
                if not key:
                    raise serializers.ValidationError(
                        {"transfer": "Pick the client the advance moves to."}
                    )
                if key == own:
                    raise serializers.ValidationError(
                        {"transfer": "That's the same guest — keep the advance on their own account."}
                    )
                target = (
                    Booking.objects.filter(client_key=key)
                    .order_by("-created_at")
                    .values("guest_name", "guest_phone")
                    .first()
                )
                if not target:
                    raise serializers.ValidationError(
                        {"transfer": "That client isn't on the register yet — their first booking creates them."}
                    )
                if booking.credit_transfers.filter(status=CreditTransfer.Status.PENDING).exists():
                    raise serializers.ValidationError(
                        {"transfer": "A transfer is already waiting on this stay — withdraw it first to send a new one."}
                    )
                CreditTransfer.objects.create(
                    branch=booking.branch,
                    booking=booking,
                    from_key=own,
                    from_name=booking.guest_name,
                    to_key=key,
                    to_name=target["guest_name"],
                    to_phone=target["guest_phone"] or "",
                    amount=held,
                    requested_by=actor,
                )
                _clear_prefetch(booking)
                return Response(self.get_serializer(booking).data)
            # The client key/name/phone the kept advance lands on.
            voucher_to = None
            if held > 0 and settle == "keep":
                voucher_to = (
                    _client_key_of(
                        booking.guest_name, booking.guest_phone,
                        booking.guest_email, booking.guest_id_number),
                    booking.guest_name, booking.guest_phone, held)
            refund = held > 0 and settle == "refund"
            if refund:
                method = vd.get("method")
                if not method:
                    raise serializers.ValidationError({"method": "Pick how the refund leaves."})
                # Money leaving the till lands inside a session, like every other payment.
                if not self._till_open(booking.branch):
                    raise serializers.ValidationError(
                        {"detail": "The till is closed — open it on the Counter page first."}
                    )
                BookingPayment.objects.create(
                    booking=booking, amount=-held, method=method,
                    reference=(vd.get("reference") or "").strip() or (
                        "Early checkout refund" if now < booking.end else "Checkout refund"),
                    created_by=actor,
                )
            # Leaving early — the stay reprices to the nights actually slept;
            # 'keep' parks the held advance on the client's own rollup key.
            _finish_checkout(booking, now, voucher_to)
        _clear_prefetch(booking)
        return Response(self.get_serializer(booking).data)

    @action(detail=True, methods=["post"])
    def recheckin(self, request, pk=None):
        """A mistaken checkout undone — the guest is back in house. The stay
        flips occupied again on its original span (an early departure had
        repriced `end` to the door; `pre_checkout_end` kept the booked one)
        and the 'advance' voucher the checkout parked as client credit goes —
        the money it stood for never left the booking's payments, so it
        matures into the resumed nights instead of double-counting. Only the
        room's last client returns: a stay that ran on the room after the
        checkout, or a live booking holding it over the restored span, locks
        the undo."""
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch)
            if booking.status not in (Booking.Status.COMPLETED, Booking.Status.CREDIT):
                raise serializers.ValidationError(
                    {"detail": f"This booking is {booking.get_status_display().lower()} — only a checked-out stay checks back in."}
                )
            if booking.room_id is None:
                raise serializers.ValidationError({"detail": "This stay has no room to return to."})
            now = timezone.now()
            co = booking.actual_end or booking.end
            end = booking.pre_checkout_end or booking.end
            _lock_rooms({booking.room_id})
            other = (
                Booking.objects.filter(room_id=booking.room_id)
                .exclude(pk=booking.pk)
                .exclude(status=Booking.Status.CANCELLED)
                .filter(
                    # Someone is in house, a reservation holds the room now or
                    # over the restored span, or a stay ran on it after this
                    # checkout — the room moved on and the undo locks.
                    Q(status=Booking.Status.OCCUPIED)
                    | Q(status=Booking.Status.RESERVED, start__lt=max(end, now), end__gt=now)
                    | Q(actual_end__gt=co)
                )
                .select_related("room")
                .first()
            )
            if other:
                raise serializers.ValidationError(
                    {"detail": f"{booking.room.name} is {other.status} to {other.guest_name} — the room was reallocated after this checkout."}
                )
            vouchers = list(booking.vouchers.filter(kind=Voucher.Kind.ADVANCE))
            if any(v.redeemed_at for v in vouchers):
                raise serializers.ValidationError(
                    {"detail": "The advance this checkout issued was already redeemed on another stay — settle it there first."}
                )
            Voucher.objects.filter(pk__in=[v.pk for v in vouchers]).delete()
            booking.status = Booking.Status.OCCUPIED
            booking.end = end
            booking.actual_end = None
            booking.pre_checkout_end = None
            booking.save(update_fields=["status", "end", "actual_end", "pre_checkout_end", "updated_at"])
            # Back in house, the stay earns commission again — whatever the
            # client's payments mature now settles out on its own.
            referral = getattr(booking, "referral", None)
            payout = referral.auto_settle(created_by=actor) if referral else None
        _clear_prefetch(booking)
        data = self.get_serializer(booking).data
        if payout:
            data["applied"] = {"commission_paid": str(payout.amount)}
        return Response(data)

    @action(detail=True, methods=["post"])
    def proceed(self, request, pk=None):
        """The guest stayed on past checkout — the advance they're holding
        pays for it. The stay's end pushes out enough nights to reach the
        next checkout boundary past now, the nights slept past checkout
        billing at the agreed rate once inside the booked span — but only
        when the settled money covers the repriced bill; `credit` keeps a
        guest whose advance can't reach that boundary in house anyway, the
        nights accruing on their account — otherwise they must pay or
        check out instead."""
        ser = ProceedBookingSerializer(data=request.data or {})
        ser.is_valid(raise_exception=True)
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch)
            if booking.status != Booking.Status.OCCUPIED:
                raise serializers.ValidationError(
                    {"detail": f"This booking is {booking.get_status_display().lower()} — only a stay in house can proceed."}
                )
            if booking.kind == Booking.Kind.DAY_REST:
                raise serializers.ValidationError(
                    {"detail": "Day rests run on hours — there's no nightly advance to spend."}
                )
            if booking.room_id is None:
                raise serializers.ValidationError(
                    {"detail": "This booking has no room yet — allocate one first."}
                )
            nights = booking.proceed_nights or (
                booking.next_boundary_nights if ser.validated_data["credit"] else 0)
            if not nights:
                raise serializers.ValidationError(
                    {"detail": "The advance held doesn't cover the nights owed — take a payment, proceed on credit, or check the guest out."}
                )
            end = booking.end
            # Lock the room, then confirm it stays free over the extension.
            _lock_rooms({booking.room_id})
            other = _room_clash(booking.room, end, end + timedelta(days=nights), booking.pk)
            if other:
                raise serializers.ValidationError(
                    {"detail": f"{booking.room.name} is already {other.status} after the current checkout ({other.guest_name}) — move the guest or check them out."}
                )
            booking.end = end + timedelta(days=nights)
            booking.save(update_fields=["end", "updated_at"])
            # The nights the held advance just bought reprice the room bill —
            # the referral's voucher settles once that bigger bill is covered
            # in full.
            referral = getattr(booking, "referral", None)
            payout = referral.auto_settle(created_by=actor) if referral else None
        _clear_prefetch(booking)
        data = self.get_serializer(booking).data
        if payout:
            data["applied"] = {"commission_paid": str(payout.amount)}
        return Response(data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        """Cancel a live booking. `settle` decides what happens to money already
        collected — 'refund' hands the paid balance back through a channel (the
        till must be open), 'voucher' turns it into a credit voucher the guest
        redeems on a future stay; the default keeps it on record as a refund due."""
        ser = CancelBookingSerializer(data=request.data or {})
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch)
            if booking.status not in Booking.ACTIVE_STATUSES:
                raise serializers.ValidationError(
                    {"detail": f"This booking is {booking.get_status_display().lower()}."}
                )
            settle = vd.get("settle") or "keep"
            paid = (booking.deposit or Decimal(0)) + sum(
                p.amount for p in booking.payments.all() if p.voided_at is None
            )
            if settle in ("refund", "voucher") and paid <= 0:
                raise serializers.ValidationError(
                    {"settle": "Nothing was collected on this booking — just cancel it."}
                )
            method, ref = vd.get("method"), (vd.get("reference") or "").strip()
            if settle == "refund":
                if not method:
                    raise serializers.ValidationError({"method": "Pick how the refund leaves."})
                # Money leaving the till lands inside a session, like every other payment.
                if not self._till_open(booking.branch):
                    raise serializers.ValidationError(
                        {"detail": "The till is closed — open it on the Counter page first."}
                    )
                BookingPayment.objects.create(
                    booking=booking, amount=-paid, method=method,
                    reference=ref or "Cancellation refund",
                    prepayment=booking.status == Booking.Status.RESERVED,
                    created_by=actor,
                )
            elif settle == "voucher":
                Voucher.objects.create(
                    branch=booking.branch, booking=booking,
                    key=_client_key_of(
                        booking.guest_name, booking.guest_phone,
                        booking.guest_email, booking.guest_id_number),
                    amount=paid, guest_name=booking.guest_name, guest_phone=booking.guest_phone,
                )
            # An advance offer parked on this stay dies with it.
            CreditTransfer.objects.filter(
                booking=booking, status=CreditTransfer.Status.PENDING
            ).update(status=CreditTransfer.Status.CANCELLED, decided_at=timezone.now(), decided_by=actor)
            booking.status = Booking.Status.CANCELLED
            booking.save(update_fields=["status", "updated_at"])
        _clear_prefetch(booking)
        return Response(self.get_serializer(booking).data)

    @action(detail=True, methods=["post"], url_path="change-room")
    def change_room(self, request, pk=None):
        """Move a live booking to another room. Only the unused nights reprice:
        credit = nights left × the current rate, cost = nights left × the new
        rate; `option` settles the difference — a straight swap, refund /
        extend / voucher / keep on a downgrade (keep leaves the balance as
        credit on the booking — nothing is refunded), top-up / shorten /
        split on an upgrade."""
        ser = RoomChangeSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        now = timezone.now()
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch)
            if booking.status not in Booking.ACTIVE_STATUSES:
                raise serializers.ValidationError(
                    {"detail": f"This booking is {booking.get_status_display().lower()} — only live stays can change rooms."}
                )
            if booking.room_id is None:
                raise serializers.ValidationError(
                    {"detail": "This reservation has no room yet — allocate one from the booking's edit instead."}
                )

            room = vd["room"]
            if room.pk == booking.room_id:
                raise serializers.ValidationError({"room": f"The guest is already in {room.name}."})
            if room.branch_id != booking.branch_id:
                raise serializers.ValidationError({"room": "That room doesn't belong to this branch."})
            if room.status != Room.Status.ACTIVE:
                raise serializers.ValidationError(
                    {"room": f"{room.name} is {room.get_status_display().lower()} and can't be booked."}
                )
            if booking.companions.filter(room=room).exists():
                raise serializers.ValidationError(
                    {"room": f"A guest on this booking already holds {room.name}."}
                )

            # Only future nights move — the nights still to sleep, counted on
            # calendar days so today's in-progress night moves too: the guest
            # sleeps it in the new room. A day rest prices flat, so none of it
            # has slept.
            nights_total = max(1, ceil((booking.end - booking.start).total_seconds() / 86400))
            nights_left = (
                nights_total
                if booking.kind == Booking.Kind.DAY_REST or now <= booking.start
                else min(
                    nights_total,
                    max(0, (timezone.localdate(booking.end) - timezone.localdate(now)).days),
                )
            )
            nights_slept = nights_total - nights_left
            if nights_left < 1:
                raise serializers.ValidationError({"detail": "This stay has ended — there's nothing left to change."})

            # The credit is what the guest was actually billed for the unused
            # nights — their agreed rate when the desk settled one, the room's
            # listed price otherwise (or always, on a listed-prices-only branch).
            old_price = booking._rate_or_listed(booking.room, booking.rate, lambda r: r.price)
            credit = nights_left * old_price
            # The new room bills the agreed rate the desk settled, else its
            # card price — a listed-prices-only branch can't take an override.
            rate = vd.get("rate")
            if rate is not None and booking.listed_only:
                raise serializers.ValidationError(
                    {"rate": "This branch bills listed prices only — the rate stays at the room's card price."}
                )
            new_price = rate if rate is not None else room.price
            cost = nights_left * new_price
            diff = credit - cost  # + money owed back to the guest · − shortfall to collect
            option = vd["option"]
            if diff == 0 and option != "switch":
                raise serializers.ValidationError({"option": "The rooms cost the same — just switch."})
            if diff > 0 and option not in ("refund", "extend", "voucher", "keep"):
                raise serializers.ValidationError(
                    {"option": "The new room is cheaper — refund the balance, extend the stay, take a voucher, or keep it as credit."}
                )
            if diff < 0 and option not in ("topup", "shorten", "split"):
                raise serializers.ValidationError(
                    {"option": "The new room costs more — top up, shorten the stay, or combine both."}
                )
            if option != "topup" and vd.get("amount") is not None:
                raise serializers.ValidationError(
                    {"amount": "Only the top-up option collects an amount."}
                )

            method, ref = vd.get("method"), (vd.get("reference") or "").strip()
            pay_amt = Decimal(0)  # + collected from the guest · − refunded to them
            voucher_amt, extra, kept, leftover = None, 0, nights_left, Decimal(0)
            new_end = booking.end

            if option == "refund":
                pay_amt = -diff
            elif option == "voucher":
                voucher_amt = diff
            elif option == "keep":
                # No refund — the whole difference stays on the booking as
                # credit (a negative balance). No money moves, so no till needed.
                leftover = diff
            elif option == "extend":
                extra = int(diff // new_price)
                if extra < 1:
                    raise serializers.ValidationError(
                        {"option": f"The balance can't buy a single extra night in {room.name} — refund it or take a voucher."}
                    )
                leftover = diff - extra * new_price
                new_end = booking.end + timedelta(days=extra)
            elif option == "topup":
                # The desk can collect more or less than the shortfall — the
                # balance stays owing or the extra rides on as advance credit.
                pay_amt = vd["amount"] if vd.get("amount") is not None else -diff
            elif option == "shorten":
                kept = int(credit // new_price)
                if kept < 1:
                    raise serializers.ValidationError(
                        {"option": f"The credit doesn't cover a single night in {room.name} — pick another room."}
                    )
                leftover = credit - kept * new_price
                new_end = booking.end - timedelta(days=nights_left - kept)
            elif option == "split":
                kept = vd.get("nights")
                if kept is None or kept > nights_left:
                    raise serializers.ValidationError(
                        {"nights": f"Keep between 1 and {nights_left} nights in the new room."}
                    )
                top = kept * new_price - credit
                if top > 0:
                    pay_amt = top
                else:
                    leftover = -top
                new_end = booking.end - timedelta(days=nights_left - kept)

            if pay_amt and not method:
                raise serializers.ValidationError({"method": "Pick how the money moves."})
            # Cash in or out lands inside a till session, like every other payment.
            if pay_amt and not self._till_open(booking.branch):
                raise serializers.ValidationError(
                    {"detail": "The till is closed — open it on the Counter page first."}
                )

            # Lock the new room, then re-check it's free over the final window —
            # from now (or the move-in, for a stay not started) to the new end.
            change_from = max(now, booking.start)
            _lock_rooms({room.pk})
            other = _room_clash(room, change_from, new_end, booking.pk)
            if other:
                raise serializers.ValidationError(
                    {"room": f"{room.name} is already {other.status} for that period ({other.guest_name})."}
                )

            payment = None
            if pay_amt:
                payment = BookingPayment.objects.create(
                    booking=booking, amount=pay_amt, method=method,
                    reference=ref or ("Room change refund" if pay_amt < 0 else "Room change top-up"),
                    prepayment=booking.status == Booking.Status.RESERVED,
                    created_by=actor,
                )
            voucher = None
            if voucher_amt:
                voucher = Voucher.objects.create(
                    branch=booking.branch, booking=booking,
                    key=_client_key_of(
                        booking.guest_name, booking.guest_phone,
                        booking.guest_email, booking.guest_id_number),
                    amount=voucher_amt, guest_name=booking.guest_name, guest_phone=booking.guest_phone,
                )
            old_room_name = booking.room.name
            booking.room = room
            booking.end = new_end
            # The agreed rate was settled for the room they left — the new room
            # bills its listed price unless the desk agreed another rate here.
            booking.rate = rate
            booking.save(update_fields=["room", "end", "rate", "updated_at"])
            # `rate` reprices the whole booked span, but the unused-nights
            # pricing above only meant the nights left to move — the slept
            # nights' price difference lands as a charge row so the bill
            # reads slept nights × old rate + kept nights × new rate.
            adjust = Decimal(nights_slept) * (old_price - new_price)
            if adjust:
                BookingPackage.objects.create(
                    booking=booking,
                    name=f"Room change reprice ({nights_slept} slept {'night' if nights_slept == 1 else 'nights'} at {old_room_name} rate)",
                    amount=adjust,
                )
            # A top-up matures the referral's commission too — pay out what's owed.
            referral = getattr(booking, "referral", None)
            payout = referral.auto_settle(created_by=actor) if referral else None

        _clear_prefetch(booking)
        applied = {
            "option": option,
            "nights_left": nights_left,
            "credit": str(credit), "cost": str(cost), "difference": str(diff),
        }
        if pay_amt < 0:
            applied["refund"] = str(-pay_amt)
        if pay_amt > 0:
            applied["topup"] = str(pay_amt)
        if payment:
            applied["receipt"] = payment.receipt_number
        if voucher:
            applied["voucher_code"], applied["voucher_amount"] = voucher.code, str(voucher.amount)
        if extra:
            applied["extra_nights"] = extra
        if kept != nights_left:
            applied["kept_nights"] = kept
        if leftover:
            applied["leftover"] = str(leftover)
        if payout:
            applied["commission_paid"] = str(payout.amount)
        return Response({"booking": self.get_serializer(booking).data, "applied": applied})

    @action(detail=True, methods=["post"])
    def convert(self, request, pk=None):
        """Convert a live day rest into a checked-in stay — the guest keeps the
        day-rest room or swaps to another, and the bill reprices to `nights`
        days from the booked start at the agreed `rate` (blank prices the room
        at its listed nightly rate). Money already paid carries over, so a stay
        priced above the day-rest charge leaves a shortfall `amount`/`method`
        collect in the same call."""
        ser = ConvertStaySerializer(data=request.data or {})
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch)
            if booking.kind != Booking.Kind.DAY_REST:
                raise serializers.ValidationError(
                    {"detail": "Only a day rest converts to a check-in."}
                )
            if booking.status not in Booking.ACTIVE_STATUSES:
                raise serializers.ValidationError(
                    {"detail": f"This booking is {booking.get_status_display().lower()}."}
                )
            now = timezone.now()
            room = vd.get("room") or booking.room
            if room is None:
                raise serializers.ValidationError({"room": "Pick a room for the stay."})
            if room.branch_id != booking.branch_id:
                raise serializers.ValidationError({"room": "That room doesn't belong to this branch."})
            if room.status != Room.Status.ACTIVE:
                raise serializers.ValidationError(
                    {"room": f"{room.name} is {room.get_status_display().lower()} and can't be booked."}
                )
            if room.pk != booking.room_id and booking.companions.filter(room=room).exists():
                raise serializers.ValidationError(
                    {"room": f"A guest on this booking already holds {room.name}."}
                )
            nights = vd.get("nights") or 1
            new_end = booking.start + timedelta(days=nights)
            if new_end <= now:
                raise serializers.ValidationError(
                    {"nights": "That wouldn't reach tonight — add more nights."}
                )
            # The room must stay free from now (or the booked start when it's
            # still ahead) through the new checkout.
            change_from = max(now, booking.start)
            _lock_rooms({room.pk})
            other = _room_clash(room, change_from, new_end, booking.pk)
            if other:
                raise serializers.ValidationError(
                    {"room": f"{room.name} is already {other.status} for that period ({other.guest_name})."}
                )
            # A split (`payments`) hands over two ready-made legs; otherwise
            # the single method/amount pair is the one leg — 'later' a marker.
            method = vd.get("method")
            amount = vd.get("amount") or Decimal(0)
            legs = vd.get("payments")
            if legs is None:
                legs = ([{"amount": Decimal(0) if method == "later" else amount,
                          "method": method, "reference": vd.get("reference")}] if method else [])
            # Collecting money lands inside a till session, like every other
            # payment — a `till` pick files it into a named past session; an
            # unpicked backdated paid-at files into the session that held it.
            till = self._filing_session(booking.branch, vd.get("till"), vd.get("paid_at"))
            if till is None and any(leg["method"] != "later" for leg in legs) and not self._till_open(booking.branch):
                raise serializers.ValidationError(
                    {"detail": "The till is closed — open it on the Counter page first."}
                )
            booking.kind = Booking.Kind.STAY
            booking.status = Booking.Status.OCCUPIED
            booking.room = room
            booking.end = new_end
            # The day-rest charge is done — `rate` reprices the stay's nights,
            # blank falls back to the room's listed nightly rate.
            booking.rate = vd.get("rate")
            booking.save(update_fields=["kind", "status", "room", "end", "rate", "updated_at"])
            made = [
                BookingPayment.objects.create(
                    booking=booking, amount=leg["amount"], method=leg["method"],
                    reference=(leg.get("reference") or "").strip() or (
                        "Pays later" if leg["method"] == "later" else "Check-in top-up"),
                    note=(vd.get("note") or "").strip(),
                    paid_at=vd.get("paid_at"),
                    created_by=actor,
                )
                for leg in legs
            ]
            self._stamp_payments(made, till, vd.get("paid_at"))
            # A collected top-up matures the referral's commission too.
            referral = getattr(booking, "referral", None)
            payout = referral.auto_settle(created_by=actor) if referral else None

        _clear_prefetch(booking)
        applied = {
            "nights": nights,
            "rate": str(booking.nightly_rate),
        }
        if made:
            applied["method"] = made[0].method
            collected = sum(p.amount for p in made)
            if collected:
                applied["topup"] = str(collected)
            applied["receipt"] = made[0].receipt_number
            if len(made) > 1:
                applied["payments"] = [
                    {"method": p.method, "amount": str(p.amount), "receipt": p.receipt_number}
                    for p in made
                ]
        if payout:
            applied["commission_paid"] = str(payout.amount)
        return Response({"booking": self.get_serializer(booking).data, "applied": applied})

    @action(detail=True, methods=["post"])
    def pay(self, request, pk=None):
        """Record a payment on a live booking — a top-up against the bill, or
        extra nights bought on the spot; `payments` splits it across two
        channels, a row and receipt per leg. The money lands in the open till
        and, when `extend_nights` is set and the room stays free, the checkout
        pushes out by that many nights at the room's nightly rate.
        `late_hours`/`late_charge` bill hours overstayed past checkout — a
        "Late check-out" charge lands on the bill riding the first leg, so
        voiding it pulls the charge back off."""
        ser = PayBookingSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch)
            # `credit` stays take payments too — that's how a checked-out
            # balance gets settled back to completed.
            if booking.status not in Booking.ACTIVE_STATUSES | {Booking.Status.CREDIT}:
                raise serializers.ValidationError(
                    {"detail": f"This booking is {booking.get_status_display().lower()} — only live stays take payments."}
                )
            # A split (`payments`) hands over two ready-made legs; otherwise
            # the single method/amount pair is the one leg — 'later' and
            # 'balance' are markers.
            legs = vd.get("payments")
            marker = legs is None and vd.get("method") in ("later", "balance")
            # A `till` pick files the money into a named session — that's how a
            # backdated payment lands in the till of the receptionist who held
            # it, even after that session closed. Without a pick the session
            # whose window held the paid time takes it — money collected then
            # counts on its own day, not the day it was typed in.
            till = self._filing_session(booking.branch, vd.get("till"), vd.get("paid_at"))
            # A marker moves no money — it doesn't need the drawer.
            if not marker and till is None and not self._till_open(booking.branch):
                raise serializers.ValidationError(
                    {"detail": "The till is closed — open it on the Counter page first."}
                )
            # A `balance` marker settles the charge from money the booking
            # already holds — an overpayment or just-redeemed credit — so some
            # balance has to be there before the charge lands. The read caches
            # the pre-charge totals on the instance — drop them at once.
            if marker and vd.get("method") == "balance":
                if booking.held_total <= 0:
                    raise serializers.ValidationError(
                        {"method": "There's no held balance on this booking to settle from."}
                    )
                _clear_prefetch(booking)

            extra = vd.get("extend_nights") or 0
            new_end = booking.end
            cost = Decimal(0)
            # A negotiated extension price — the bill repriced the nights at
            # the room's rate, so the delta lands as a charge row the payment
            # carries and a void pulls back off with the nights.
            adjust_row = None
            if extra:
                if booking.room_id is None:
                    raise serializers.ValidationError(
                        {"extend_nights": "This booking has no room yet — allocate one first, then extend."}
                    )
                if booking.status == Booking.Status.CREDIT:
                    raise serializers.ValidationError(
                        {"extend_nights": "This stay already checked out — there's no stay left to extend."}
                    )
                if booking.kind == Booking.Kind.DAY_REST:
                    raise serializers.ValidationError(
                        {"extend_nights": "Day rests run on hours — this booking can't stretch by nights."}
                    )
                new_end = booking.end + timedelta(days=extra)
                if new_end <= timezone.now():
                    raise serializers.ValidationError(
                        {"extend_nights": "That wouldn't reach tonight — add more nights or check the guest out."}
                    )
                # Lock the room, then confirm it's free over the extension window.
                _lock_rooms({booking.room_id})
                other = _room_clash(booking.room, booking.end, new_end, booking.pk)
                if other:
                    raise serializers.ValidationError(
                        {"extend_nights": f"{booking.room.name} is already {other.status} after the current checkout ({other.guest_name})."}
                    )
                cost = extra * booking._rate_or_listed(booking.room, booking.rate, lambda r: r.price)
                booking.end = new_end
                booking.save(update_fields=["end", "updated_at"])
                extend_charge = vd.get("extend_charge")
                if extend_charge is not None and extend_charge != cost:
                    adjust_row = BookingPackage.objects.create(
                        booking=booking,
                        name=f"Extension charge ({extra}n)",
                        amount=extend_charge - cost,
                    )
                    _clear_prefetch(booking)

            # Hours overstayed past checkout bill as a "Late check-out" charge
            # row — the payment below settles it, and nulling that payment
            # pulls the charge back off the bill like a refunded package.
            late_hours = vd.get("late_hours") or 0
            charge_row = None
            if late_hours:
                if booking.status != Booking.Status.OCCUPIED:
                    raise serializers.ValidationError(
                        {"late_hours": "Only an in-house stay can run late on checkout."}
                    )
                charge_row = BookingPackage.objects.create(
                    booking=booking,
                    name=f"Late check-out ({late_hours}h)",
                    amount=vd["late_charge"],
                )
                # The new charge feeds the bill — drop the prefetched package
                # list and memoized totals before the settle checks below run.
                _clear_prefetch(booking)

            entries = legs if legs is not None else [{
                "amount": vd.get("amount") or Decimal(0),
                "method": vd.get("method"),
                "reference": vd.get("reference"),
            }]
            fallback = (
                "Pays later" if vd.get("method") == "later"
                else "Held balance" if vd.get("method") == "balance"
                else "Stay extension" if extra
                else "Late check-out" if late_hours
                else "Balance settlement" if booking.status == Booking.Status.CREDIT
                else "Prepayment" if booking.status == Booking.Status.RESERVED else "Top-up"
            )
            # A resubmitted request would write each leg a second time —
            # identical to one filed moments ago is the tell. The rollback
            # undoes the extension / late charge staged above too.
            if _resubmitted_payment(booking, [
                {"method": e["method"], "amount": e["amount"],
                 "reference": (e.get("reference") or "").strip() or fallback}
                for e in entries
            ], paid_at=vd.get("paid_at")):
                raise serializers.ValidationError(
                    {"detail": "This exact payment was recorded moments ago — if it's genuinely a second one, wait a few seconds and submit again."}
                )
            made = [
                BookingPayment.objects.create(
                    booking=booking, amount=e["amount"], method=e["method"],
                    reference=(e.get("reference") or "").strip() or fallback,
                    note=(vd.get("note") or "").strip(),
                    paid_at=vd.get("paid_at"),
                    prepayment=booking.status == Booking.Status.RESERVED and not marker,
                    created_by=actor,
                    # The nights bought ride the payment's first leg — nulling
                    # it pulls them back off the checkout.
                    extended_nights=extra if i == 0 else 0,
                    # The late check-out charge rides the first leg too — a
                    # void takes it off the bill with the money. So does a
                    # negotiated extension's price adjustment.
                    package=(charge_row or adjust_row) if i == 0 else None,
                )
                for i, e in enumerate(entries)
            ]
            self._stamp_payments(made, till, vd.get("paid_at"))
            if booking.status == Booking.Status.CREDIT:
                # The guest came back and settled — a cleared balance reads as
                # an ordinary completed stay again. A referenced bill's VAT
                # share counts as settled too, topping the money up.
                paid = (booking.deposit or Decimal(0)) + (
                    BookingPayment.objects.filter(booking=booking, voided_at__isnull=True)
                    .aggregate(s=Sum("amount"))["s"] or Decimal(0)
                )
                bill = Decimal(self.get_serializer(booking).get_bill(booking))
                paid += min(booking.tax_vat, max(bill - paid, Decimal(0)))
                if bill - paid <= 0:
                    booking.status = Booking.Status.COMPLETED
                    booking.save(update_fields=["status", "updated_at"])

            # A referral's unpaid commission settles itself — the client's
            # payment pays it out through the referral's payout channel.
            referral = getattr(booking, "referral", None)
            payout = referral.auto_settle(created_by=actor) if referral else None

        _clear_prefetch(booking)
        applied = {
            "amount": str(sum(p.amount for p in made)),
            "method": made[0].method,
            "receipt": made[0].receipt_number,
        }
        if len(made) > 1:
            applied["payments"] = [
                {"method": p.method, "amount": str(p.amount), "receipt": p.receipt_number}
                for p in made
            ]
        if payout:
            applied["commission_paid"] = str(payout.amount)
        if extra:
            applied["extra_nights"] = extra
            applied["cost"] = str(vd["extend_charge"] if vd.get("extend_charge") is not None else cost)
        if late_hours:
            applied["late_hours"], applied["late_charge"] = late_hours, str(vd["late_charge"])
        return Response({"booking": self.get_serializer(booking).data, "applied": applied})

    @action(detail=True, methods=["post"], url_path="edit-payment")
    def edit_payment(self, request, pk=None):
        """Correct a recorded payment — amount, channel, reference, note or the
        time it was paid. Every edit demands the editor's staff code and writes
        a correction row carrying the reason and who made it, so the money
        ledger never changes silently or anonymously. A correction rewrites
        the record — no money moves, so no till is needed."""
        ser = PaymentEditSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch, everyone=True)
            payment = get_object_or_404(
                BookingPayment.objects.select_for_update(), pk=vd["payment"], booking=booking,
            )
            # Markers and house-credit rows aren't desk money — they're written
            # by their own flows, never re-written by hand.
            if payment.method in (BookingPayment.Method.LATER, BookingPayment.Method.VOUCHER, BookingPayment.Method.BALANCE):
                raise serializers.ValidationError(
                    {"payment": "A marker or house-credit row can't be corrected."}
                )
            # A nulled row counts as no money — there's nothing left to correct.
            if payment.voided_at:
                raise serializers.ValidationError(
                    {"payment": "This payment is nulled — it can't be corrected."}
                )
            # A `till` pick re-files the payment into that session's window —
            # it rewrites the record stamp like a `created_at` correction.
            if vd.get("till") is not None:
                session = self._till_session(booking.branch, vd["till"])
                vd["created_at"] = session.stamp_inside(
                    vd.get("paid_at") or payment.paid_at or timezone.now()
                )
            elif vd.get("created_at") is None or vd["created_at"] == payment.created_at:
                # No real re-file — an echoed stamp counts as none sent — the
                # paid time still decides the window: a payment stamped outside
                # the session that held its money (recorded today, paid
                # yesterday) moves back onto that session, re-created when none
                # ran, so a plain correction also repairs a wrong filing.
                when = (vd["paid_at"] if "paid_at" in vd else payment.paid_at) or payment.created_at
                session = TillSession.filing_for(booking.branch, when)
                if session is not None and not session.covers(payment.created_at):
                    vd["created_at"] = session.stamp_inside(when)
                else:
                    vd.pop("created_at", None)
            changes = {}
            for field in ("amount", "method", "reference", "note", "paid_at", "created_at"):
                if field not in vd:
                    continue
                old = getattr(payment, field)
                new = vd[field]
                if field in ("reference", "note"):
                    new = new.strip()
                if field == "amount":
                    old, new = old or Decimal(0), new or Decimal(0)
                if old == new:
                    continue
                show = lambda v: v.isoformat() if hasattr(v, "isoformat") else (str(v) if v is not None else None)
                changes[field] = [show(old), show(new)]
                setattr(payment, field, new)
            if not changes:
                raise serializers.ValidationError({"detail": "Nothing changed — the payment already reads that."})
            # created_at is auto_now_add — it only stamps on INSERT, so the
            # corrected value persists through a normal save().
            payment.save()
            # An amount correction moves the money the referral's commission
            # matured off — a raise pays the newly matured share out while the
            # stay is in house, a cut claws the overpaid payouts back.
            payout = None
            commission_reverted = Decimal(0)
            if "amount" in changes:
                referral = getattr(booking, "referral", None)
                if referral is not None:
                    paid_out, commission_reverted = referral.clawback_overpaid()
                    if commission_reverted:
                        changes["referral_paid_out"] = [str(paid_out), str(paid_out - commission_reverted)]
                    else:
                        payout = referral.auto_settle(created_by=actor)
            BookingPaymentCorrection.objects.create(
                payment=payment, changes=changes,
                reason=vd["reason"], corrected_by=actor,
            )
        _clear_prefetch(booking)
        applied = {
            "payment": payment.pk, "changes": changes, "reason": vd["reason"],
        }
        if payout:
            applied["commission_paid"] = str(payout.amount)
        if commission_reverted:
            applied["commission_reverted"] = str(commission_reverted)
        return Response({"booking": self.get_serializer(booking).data, "applied": applied})

    @action(detail=True, methods=["post"], url_path="void-payment")
    def void_payment(self, request, pk=None):
        """Null a recorded payment — the branch manager's undo for money that
        should never have been taken. The row stops counting as money
        everywhere, so the client stands as they did before it landed: nights
        it stretched the stay by pull back off the checkout, a package sale it
        collected comes off the bill, a checked-out balance it had settled
        re-opens — the stay goes back out on credit — and commission the money
        had matured claws back off the referral's payouts.
        The row stays on record marked voided with who and why; the void
        itself writes a correction row, so the money ledger never changes
        without a note."""
        ser = PaymentVoidSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        user = request.user
        # Nulling money is a manager call — receptionists only correct records.
        if user.role != User.Role.BRANCH_MANAGER and user.role not in BNB_ROLES:
            raise PermissionDenied("Only the branch manager can null a payment.")
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch, everyone=True)
            payment = get_object_or_404(
                BookingPayment.objects.select_for_update(), pk=vd["payment"], booking=booking,
            )
            if payment.voided_at:
                raise serializers.ValidationError({"payment": "This payment is already nulled."})
            # A house-credit row redeems the client's vouchers — reversing it
            # means un-redeeming them, which is the voucher flow's own job.
            if payment.method == BookingPayment.Method.VOUCHER:
                raise serializers.ValidationError(
                    {"payment": "An advance-credit row can't be nulled — its vouchers would have to be un-redeemed."}
                )
            changes = {"voided": ["live", "voided"], "amount": [str(payment.amount), "0.00"]}
            # Nights the payment stretched the stay by pull back off checkout —
            # clamped so the revert can't shrink the stay past its start.
            drop = 0
            if payment.extended_nights:
                span_days = int((booking.end - booking.start).total_seconds() // 86400)
                drop = min(payment.extended_nights, max(span_days - 1, 0))
                if drop:
                    old_end = booking.end
                    booking.end = booking.end - timedelta(days=drop)
                    booking.save(update_fields=["end", "updated_at"])
                    changes["end"] = [old_end.isoformat(), booking.end.isoformat()]
                changes["extended_nights"] = [str(payment.extended_nights), "0"]
                payment.extended_nights = 0
            # A package sale this payment collected comes off the bill with it
            # — the sale and its money were one desk action.
            package_removed = None
            if payment.package_id:
                sale = payment.package
                package_removed = sale.name
                changes["package"] = [sale.name, None]
                payment.package = None
                sale.delete()
            payment.voided_at = timezone.now()
            payment.voided_by = actor
            payment.void_reason = vd["reason"]
            payment.save()
            # A voided settlement re-opens the checked-out balance — the stay
            # goes back out on credit like it stood before the payment landed.
            if booking.status == Booking.Status.COMPLETED and booking.actual_end:
                _clear_prefetch(booking)
                paid = (booking.deposit or Decimal(0)) + (
                    BookingPayment.objects.filter(booking=booking, voided_at__isnull=True)
                    .aggregate(s=Sum("amount"))["s"] or Decimal(0)
                )
                bill = booking.bill_total
                paid += min(booking.tax_vat, max(bill - paid, Decimal(0)))
                if bill - paid > 0:
                    booking.status = Booking.Status.CREDIT
                    booking.save(update_fields=["status", "updated_at"])
                    changes["booking_status"] = ["completed", "credit"]
            # The referral's commission matures off what the client actually
            # paid — the nulled money un-matures it. Payouts already handed to
            # the referrer claw back to what the remaining money earns: the
            # newest paid payouts shrink and a fully clawed one drops off.
            referral = getattr(booking, "referral", None)
            commission_reverted = Decimal(0)
            if referral is not None:
                paid_out, commission_reverted = referral.clawback_overpaid()
                if commission_reverted:
                    changes["referral_paid_out"] = [str(paid_out), str(paid_out - commission_reverted)]
            BookingPaymentCorrection.objects.create(
                payment=payment, changes=changes,
                reason=vd["reason"], corrected_by=actor,
            )
        _clear_prefetch(booking)
        applied = {
            "payment": payment.pk, "receipt": payment.receipt_number,
            "voided": True, "reason": vd["reason"],
        }
        if drop:
            applied["nights_deducted"] = drop
        if package_removed:
            applied["package_removed"] = package_removed
        if commission_reverted:
            applied["commission_reverted"] = str(commission_reverted)
        if "booking_status" in changes:
            applied["status"] = booking.status
        return Response({"booking": self.get_serializer(booking).data, "applied": applied})

    @action(detail=False, methods=["get"], url_path="client-credit")
    def client_credit(self, request):
        """A client's outstanding house-held credit — the unredeemed vouchers
        on their rollup key — plus what they still owe on stays checked out
        on credit. `?key=` takes the same key the clients rollup reports
        (id:…/ph:…/em:…/nm:…), so a check-in can look the client up and flag
        both sides of their account before their booking exists."""
        key = (request.query_params.get("key") or "").strip()
        if not key:
            raise serializers.ValidationError({"key": "Send the client's rollup key."})
        qs = Voucher.objects.filter(key=key, redeemed_at__isnull=True).order_by("created_at")
        # Stays the client left while still owing — flagged so the next
        # check-in can warn the desk there's a balance to collect.
        owing_qs = (
            Booking.objects.filter(client_key=key, status=Booking.Status.CREDIT)
            .select_related("room", "branch__settings")
            .prefetch_related("payments", "extra_packages", "companions__room")
            .order_by("-actual_end")
        )
        if request.user.role not in BNB_ROLES:
            qs = qs.filter(branch=request.user.branch)
            owing_qs = owing_qs.filter(branch=request.user.branch)
        vouchers = list(qs)
        total = sum((v.amount for v in vouchers), Decimal(0))
        owing = list(owing_qs)
        return Response({
            "total": str(total),
            "owed": str(sum((b.due_total for b in owing), Decimal(0))),
            "owing": [{
                "id": b.id,
                "room": b.room.name if b.room_id else None,
                "checked_out": b.actual_end,
                "balance": str(b.due_total),
            } for b in owing],
            "vouchers": [{
                "id": v.id, "code": v.code, "kind": v.kind,
                "kind_label": v.get_kind_display(),
                "amount": str(v.amount), "created_at": v.created_at,
                "booking": v.booking_id, "branch": v.branch_id,
            } for v in vouchers],
        })

    @action(detail=True, methods=["post"], url_path="redeem-credit")
    def redeem_credit(self, request, pk=None):
        """Spend the client's outstanding credit on this booking — every
        unredeemed voucher on their rollup key settles onto the bill as one
        'voucher' payment. `amount` caps how much of the credit spends — a
        part-settle leaves the rest held, a voucher straddling the cap splits
        so exactly `amount` lands. Credit past the bill simply stays held on
        the stay, like any advance. No money moves, so no till is needed."""
        cap = None
        if request.data.get("amount") not in (None, ""):
            try:
                cap = Decimal(str(request.data["amount"]))
            except InvalidOperation:
                raise serializers.ValidationError({"amount": "Enter a valid amount."})
            if cap <= 0:
                raise serializers.ValidationError({"amount": "The amount must be more than zero."})
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch)
            if booking.status not in Booking.ACTIVE_STATUSES | {Booking.Status.CREDIT}:
                raise serializers.ValidationError(
                    {"detail": f"This booking is {booking.get_status_display().lower()} — only live stays take credit."}
                )
            key = _client_key_of(
                booking.guest_name, booking.guest_phone,
                booking.guest_email, booking.guest_id_number)
            vouchers = list(
                Voucher.objects.select_for_update()
                .filter(branch=booking.branch, key=key, redeemed_at__isnull=True)
                .order_by("created_at")
            )
            if not vouchers:
                raise serializers.ValidationError(
                    {"detail": "This client has no outstanding credit to redeem."}
                )
            if cap is not None:
                # Take whole vouchers oldest-first until the cap is met — the
                # one straddling it splits, so exactly `amount` lands and the
                # leftover stays outstanding on a new voucher.
                taken = []
                running = Decimal(0)
                for v in vouchers:
                    if running >= cap:
                        break
                    if v.amount <= cap - running:
                        taken.append(v)
                        running += v.amount
                    else:
                        need = cap - running
                        Voucher.objects.create(
                            branch=v.branch, booking=v.booking, kind=v.kind,
                            key=v.key, amount=v.amount - need,
                            guest_name=v.guest_name, guest_phone=v.guest_phone,
                        )
                        v.amount = need
                        v.save(update_fields=["amount"])
                        taken.append(v)
                        running += need
                vouchers = taken
            total = sum((v.amount for v in vouchers), Decimal(0))
            now = timezone.now()
            Voucher.objects.filter(pk__in=[v.pk for v in vouchers]).update(
                redeemed_at=now, redeemed_by=actor, redeemed_booking=booking,
            )
            codes = ", ".join(v.code or f"#{v.id}" for v in vouchers)
            payment = BookingPayment.objects.create(
                booking=booking, amount=total, method=BookingPayment.Method.VOUCHER,
                reference=f"Advance credit {codes}",
                prepayment=booking.status == Booking.Status.RESERVED,
                created_by=actor,
            )
            if booking.status == Booking.Status.CREDIT:
                # Credit settling a checked-out balance reads as an ordinary
                # completed stay again, like any other settlement.
                paid = (booking.deposit or Decimal(0)) + (
                    BookingPayment.objects.filter(booking=booking, voided_at__isnull=True)
                    .aggregate(s=Sum("amount"))["s"] or Decimal(0)
                )
                bill = Decimal(self.get_serializer(booking).get_bill(booking))
                paid += min(booking.tax_vat, max(bill - paid, Decimal(0)))
                if bill - paid <= 0:
                    booking.status = Booking.Status.COMPLETED
                    booking.save(update_fields=["status", "updated_at"])
            # Credit settling the room bill releases the referral's commission
            # like any other payment — a balance cleared after checkout counts.
            referral = getattr(booking, "referral", None)
            payout = referral.auto_settle(created_by=actor) if referral else None
        _clear_prefetch(booking)
        applied = {
            "amount": str(total), "method": "voucher",
            "vouchers": [v.code or f"#{v.id}" for v in vouchers],
            "receipt": payment.receipt_number,
        }
        if payout:
            applied["commission_paid"] = str(payout.amount)
        return Response({"booking": self.get_serializer(booking).data, "applied": applied})

    @action(detail=True, methods=["post"], url_path="add-package")
    def add_package(self, request, pk=None):
        """Sell an extra package to a guest on a live booking — the catalogue
        name and price snapshot onto the bill. Send `method` to collect the
        money in the same call; it lands in the open till like any payment."""
        ser = AddPackageSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            actor = _desk_actor(request, booking.branch)
            if booking.status not in Booking.ACTIVE_STATUSES:
                raise serializers.ValidationError(
                    {"detail": f"This booking is {booking.get_status_display().lower()} — only live stays take packages."}
                )
            pkg = vd["package"]
            if pkg.branch_id != booking.branch_id:
                raise serializers.ValidationError({"package": f"{pkg.name} doesn't belong to this branch."})
            if pkg.status != ExtraPackage.Status.ACTIVE:
                raise serializers.ValidationError({"package": f"{pkg.name} is suspended and can't be sold."})
            # `guest` is the party position — 0 = main guest, n = companions[n-1].
            companions = list(booking.companions.all())
            gi = vd["guest"]
            if gi > len(companions):
                raise serializers.ValidationError({"guest": "That guest isn't on this booking."})
            companion = companions[gi - 1] if gi else None
            method, ref = vd.get("method"), (vd.get("reference") or "").strip()
            # Collecting money lands inside a till session, like every other payment.
            if method and not self._till_open(booking.branch):
                raise serializers.ValidationError(
                    {"detail": "The till is closed — open it on the Counter page first."}
                )
            # Several units land on one row at qty × the snapshot price — the
            # name carries the count so the bill still reads one line per sale.
            qty = vd["quantity"]
            total = pkg.amount * qty
            label = pkg.name if qty == 1 else f"{pkg.name} ×{qty}"
            # The same sale sent twice — a resubmitted click — would collect
            # its payment leg twice too.
            if method and _resubmitted_payment(booking, [{
                "companion": companion.pk if companion else None,
                "method": method, "amount": total, "reference": ref or label,
            }]):
                raise serializers.ValidationError(
                    {"detail": "This sale was recorded moments ago — if it's genuinely a second one, wait a few seconds and submit again."}
                )
            row = BookingPackage.objects.create(
                booking=booking, companion=companion, package=pkg,
                name=label, amount=total,
            )
            payment = None
            if method:
                payment = BookingPayment.objects.create(
                    booking=booking, companion=companion, amount=total,
                    method=method, reference=ref or label, package=row,
                    prepayment=booking.status == Booking.Status.RESERVED,
                    created_by=actor,
                )
                # Package money never matures the voucher — this just re-checks
                # whether the room's bill stands settled.
                referral = getattr(booking, "referral", None)
                payout = referral.auto_settle(created_by=actor) if referral else None
            else:
                payout = None

        _clear_prefetch(booking)
        applied = {"name": label, "amount": str(total)}
        if payment:
            applied["paid"] = str(payment.amount)
            applied["receipt"] = payment.receipt_number
        if payout:
            applied["commission_paid"] = str(payout.amount)
        return Response({"booking": self.get_serializer(booking).data, "applied": applied})

    @action(detail=True, methods=["post"], url_path="remove-package")
    def remove_package(self, request, pk=None):
        """Take a sold package off a booking — a mistaken pick at the desk. The
        snapshot row drops off the bill; money already collected stays on
        record and is corrected through the payment flow when it must move."""
        row_id = request.data.get("package")
        with transaction.atomic():
            booking = get_object_or_404(self.get_queryset().select_for_update(), pk=self.kwargs["pk"])
            self.check_object_permissions(request, booking)
            _desk_actor(request, booking.branch)
            if booking.status == Booking.Status.CANCELLED:
                raise serializers.ValidationError(
                    {"detail": "This booking is cancelled — its packages stay on record."}
                )
            row = booking.extra_packages.filter(pk=row_id).first()
            if row is None:
                raise serializers.ValidationError({"package": "That package isn't on this booking."})
            name = row.name
            row.delete()
        _clear_prefetch(booking)
        return Response({"booking": self.get_serializer(booking).data, "applied": {"name": name}})

    @action(detail=False, methods=["get"])
    def accounts(self, request):
        """Per-room money rollup — one grouped query instead of serialising the
        whole booking table for the accounts page to sum client-side."""
        day_rest = When(kind=Booking.Kind.DAY_REST, then=Value(0))
        pkg = (
            BookingPackage.objects.filter(booking=OuterRef("pk"))
            .values("booking").annotate(s=Sum("amount")).values("s")
        )
        rows = (
            self.get_queryset()
            .exclude(status=Booking.Status.CANCELLED)
            # Reservations booked without a room aren't per-room revenue yet.
            .exclude(room__isnull=True)
            .annotate(n=_booking_nights())
            .annotate(pkg=Coalesce(Subquery(pkg, output_field=_MONEY), Value(0), output_field=_MONEY))
            .values("room")
            .annotate(
                bookings=Count("id"),
                nights=Sum(Case(day_rest, default=F("n"), output_field=IntegerField())),
                billed=Sum(ExpressionWrapper(_room_charge() + F("pkg"), output_field=_MONEY)),
                deposits=Sum(Coalesce(F("deposit"), Value(0), output_field=_MONEY)),
            )
            .order_by("room")
        )
        return Response(list(rows))

    @action(detail=False, methods=["get"])
    def clients(self, request):
        """Per-client rollup — groups bookings by the same client key the app
        assigns, so the directory stays one grouped query at any table size.
        `?from=&to=` (ISO) also returns per-client range stats: a stay is
        "in range" when it overlaps the period at all. `?scope=all` widens the
        directory to every client in the system — the manager's guest history
        isn't limited to their own branch's register."""
        base = self.get_queryset()
        if request.query_params.get("scope") == "all" and request.user.role == User.Role.BRANCH_MANAGER:
            base = Booking.objects.all()
        qs = (
            base.annotate(n=_booking_nights())
            # The stored rollup key — grouping on the indexed column avoids a
            # REGEXP_REPLACE + CASE over every booking row.
            .annotate(key=F("client_key"))
        )
        frm, to = _parse_dt(request.query_params.get("from")), _parse_dt(request.query_params.get("to"))
        overlap = Q(pk__isnull=False)
        if frm and to:
            overlap = Q(start__lt=to) & Q(end__gt=frm)
        cancelled = Q(status=Booking.Status.CANCELLED)
        # Roomless reservations bill zero room charge — `_room_charge` coalesces
        # the room card to 0 and drops an agreed rate when no room carries it.
        room_charge = _room_charge()
        flag = lambda cond: Max(Case(When(cond, then=Value(1)), default=Value(0), output_field=IntegerField()))
        # Payment/package totals used to be two correlated subqueries per
        # booking row — thousands of extra evaluations per rollup. They group
        # per client key in one scan each instead, then merge into the rows.
        rows = list(
            qs.values("key")
            .annotate(
                name=Max("guest_name"),
                phone=Max("guest_phone"),
                email=Max("guest_email"),
                id_type=Max("guest_id_type"),
                id_number=Max("guest_id_number"),
                nationality=Max("guest_nationality"),
                notes=Max("guest_notes"),
                bookings=Count("id"),
                stays=Sum(Case(When(cancelled, then=Value(0)), default=Value(1), output_field=IntegerField())),
                nights=Sum(
                    Case(When(cancelled | Q(kind=Booking.Kind.DAY_REST), then=Value(0)), default=F("n"), output_field=IntegerField())
                ),
                billed=Sum(Case(When(cancelled, then=Value(0)), default=room_charge, output_field=_MONEY)),
                deposits=Sum(Case(When(cancelled, then=Value(0)), default=Coalesce(F("deposit"), Value(0), output_field=_MONEY), output_field=_MONEY)),
                last_visit=Max("start"),
                since=Min("created_at"),
                in_house=flag(Q(status=Booking.Status.OCCUPIED)),
                has_credit=flag(Q(status=Booking.Status.CREDIT)),
                has_reservation=flag(Q(status=Booking.Status.RESERVED)),
                has_day_rest=flag(~cancelled & Q(kind=Booking.Kind.DAY_REST)),
                in_range=flag(overlap),
                visits=Sum(Case(When(overlap & ~cancelled, then=Value(1)), default=Value(0), output_field=IntegerField())),
            )
            .order_by("-last_visit")
        )
        live = base.exclude(status=Booking.Status.CANCELLED)
        pay_totals = dict(
            BookingPayment.objects.filter(booking__in=live, voided_at__isnull=True)
            .values("booking__client_key").annotate(s=Sum("amount"))
            .values_list("booking__client_key", "s")
        )
        pkg_totals = dict(
            BookingPackage.objects.filter(booking__in=live)
            .values("booking__client_key").annotate(s=Sum("amount"))
            .values_list("booking__client_key", "s")
        )
        for r in rows:
            r["paid"] = (r.pop("deposits") or Decimal(0)) + (pay_totals.get(r["key"]) or Decimal(0))
            r["billed"] = (r["billed"] or Decimal(0)) + (pkg_totals.get(r["key"]) or Decimal(0))
        # Suspension and outstanding credit used to be three correlated
        # subqueries per booking row; they're per-(branch, key) lookups instead,
        # merged like the payment totals. Only (branch, key) pairs a row in the
        # rollup actually carries may contribute — a voucher or suspension on a
        # branch the client never booked doesn't leak in.
        keys = [r["key"] for r in rows]
        susp_map, credit_map = {}, {}
        pairs = None
        if keys:
            # Almost always a single branch in scope — then every key pairs
            # with it and the distinct scan is unnecessary.
            branch_ids = set(base.values_list("branch_id", flat=True).distinct())
            if len(branch_ids) == 1:
                pairs = {(next(iter(branch_ids)), k) for k in keys}
            else:
                pairs = set(base.values_list("branch_id", "client_key").distinct())
        if pairs:
            for br, key, reason in (
                ClientSuspension.objects.filter(key__in=keys)
                .values_list("branch_id", "key", "reason")
            ):
                if (br, key) in pairs:
                    susp_map.setdefault(key, []).append(reason or "")
            for br, key, s in (
                Voucher.objects.filter(key__in=keys, redeemed_at__isnull=True)
                .values("branch", "key").annotate(s=Sum("amount")).values_list("branch", "key", "s")
            ):
                if (br, key) in pairs and s is not None:
                    credit_map[key] = max(credit_map.get(key) or Decimal(0), s)
        for r in rows:
            r["suspended"] = r["key"] in susp_map
            r["suspend_reason"] = max(susp_map[r["key"]]) if r["key"] in susp_map else None
            r["credit"] = credit_map.get(r["key"], Decimal(0))
        # Which houses each client has used — the system-wide directory lists
        # them on the Branch column; `in_house_at` names where they're checked
        # in right now so the In-house flag says which house.
        branch_names: dict[str, set[str]] = {}
        house_at: dict[str, set[str]] = {}
        for key, bname, bstatus in base.values_list("client_key", "branch__name", "status").distinct():
            branch_names.setdefault(key, set()).add(bname)
            if bstatus == Booking.Status.OCCUPIED:
                house_at.setdefault(key, set()).add(bname)
        for r in rows:
            r["branches"] = sorted(branch_names.get(r["key"], ()))
            r["in_house_at"] = " · ".join(sorted(house_at.get(r["key"], ()))) or None
        # Stays per branch — the directory column counts each house's stays.
        # A user allocated to a branch only ever sees their own house's tally.
        stay_counts = base.exclude(status=Booking.Status.CANCELLED)
        if request.user.branch_id:
            stay_counts = stay_counts.filter(branch_id=request.user.branch_id)
        stays_at: dict[str, list[dict]] = {}
        for key, bname, n in (
            stay_counts.values_list("client_key", "branch__name")
            .annotate(n=Count("id")).order_by("branch__name")
        ):
            stays_at.setdefault(key, []).append({"branch": bname, "stays": n})
        for r in rows:
            r["stays_at"] = stays_at.get(r["key"], [])
        # Clear requests — pending ones flag their rows so the desk sees the
        # wipe waits on the admin; approved ones keep the client listed on
        # their snapshot with an empty history, until a fresh booking under
        # the same key rebuilds the rollup row.
        cleared_qs = ClientClearRequest.objects.filter(
            status=ClientClearRequest.Status.APPROVED
        ).select_related("branch")
        pending_qs = ClientClearRequest.objects.filter(status=ClientClearRequest.Status.PENDING)
        if request.user.role not in BNB_ROLES:
            cleared_qs = cleared_qs.filter(branch=request.user.branch)
            pending_qs = pending_qs.filter(branch=request.user.branch)
        cleared = list(cleared_qs)
        pending_keys = set(pending_qs.values_list("key", flat=True))
        susp_by_pair = {
            (b, k): reason for b, k, reason in ClientSuspension.objects
            .filter(key__in=[cr.key for cr in cleared])
            .values_list("branch_id", "key", "reason")
        }
        have = {r["key"] for r in rows}
        for r in rows:
            r["cleared"] = False
            r["cleared_at"] = None
            r["clear_pending"] = r["key"] in pending_keys
        for cr in cleared:
            if cr.key in have or cr.key in pending_keys:
                continue
            susp_reason = susp_by_pair.get((cr.branch_id, cr.key))
            # The houses the wipe ran at — a branch user only ever sees their
            # own house's tally, matching `stay_counts` above.
            wiped_names = sorted(cr.cleared_branches or [cr.branch.name])
            if request.user.role not in BNB_ROLES:
                wiped_names = [n for n in wiped_names if n == cr.branch.name] or [cr.branch.name]
            rows.append({
                "key": cr.key, "name": cr.guest_name, "phone": cr.guest_phone,
                "email": cr.guest_email, "id_type": cr.guest_id_type,
                "id_number": cr.guest_id_number, "nationality": cr.guest_nationality,
                "notes": cr.guest_notes, "bookings": 0, "stays": 0, "nights": 0,
                "billed": Decimal(0), "paid": Decimal(0), "last_visit": None,
                "since": cr.created_at, "in_house": 0, "has_credit": 0,
                "has_reservation": 0, "has_day_rest": 0,
                "in_range": 0 if (frm and to) else 1, "visits": 0,
                "suspended": susp_reason is not None, "suspend_reason": susp_reason,
                "credit": Decimal(0), "branches": wiped_names, "in_house_at": None,
                "stays_at": [{"branch": n, "stays": 0} for n in wiped_names],
                "cleared": True, "cleared_at": cr.cleared_at, "clear_pending": False,
            })
        # Min/Max avoid CONVERT_TZ, which returns NULL on MySQL installs whose
        # timezone tables aren't loaded (that's what .dates()/`__year` rely on).
        span = base.aggregate(mn=Min("start"), mx=Max("end"))
        years = list(range(span["mx"].year, span["mn"].year - 1, -1)) if span["mn"] and span["mx"] else []
        return Response({"clients": rows, "years": years})

    @action(detail=False, methods=["get"])
    def corrections(self, request):
        """Payment corrections made inside the period — money records rewritten
        by hand. Reports show them beside the money so an edited (e.g.
        backdated) payment doesn't silently slip between report days.
        `?from`/`?to` bound the correction's own stamp, `?branch` scopes it."""
        user = request.user
        qs = BookingPaymentCorrection.objects.select_related(
            "corrected_by", "payment", "payment__booking", "payment__booking__room",
            "payment__booking__branch",
        ).order_by("-created_at")
        if user.role in BNB_ROLES:
            if branch := request.query_params.get("branch"):
                qs = qs.filter(payment__booking__branch_id=branch)
        else:
            qs = qs.filter(payment__booking__branch=user.branch)
        qs = _range(request, qs, "created_at")
        return Response([_correction_dict(c) for c in qs[:500]])


def _path_key(key: str) -> str:
    """`client_key` rides in the URL path — its `:` arrives percent-encoded
    (`ph%3A254…`), and a host that forwards the request without decoding the
    path hands the view the encoded text, which matches nothing in the
    database. Decode level by level — a proxy can even re-encode it, delivering
    `ph%253A…`. Each form gets an existence check first because a stored key
    may legitimately carry '%' itself (e.g. inside an ID number)."""
    for _ in range(4):
        if (
            "%" not in key
            or Booking.objects.filter(client_key=key).exists()
            or ClientClearRequest.objects.filter(key=key).exists()
        ):
            return key
        decoded = unquote(key)
        if decoded == key:
            return key
        key = decoded
    return key


class ClientPortalView(APIView):
    """One client's profile — the guest fields live on their bookings, so edits
    fan out to every row under the same rollup key. `status` suspends or
    reinstates the client for new bookings; the hold is keyed like the rollup,
    and follows the client if the edit moves them to a new key."""

    permission_classes = [CanManageBookings]

    PROFILE_FIELDS = (
        "guest_name", "guest_phone", "guest_email", "guest_id_type",
        "guest_id_number", "guest_nationality", "guest_notes",
    )

    def _bookings(self, request, key):
        qs = Booking.objects.select_related("branch")
        if request.user.role not in BNB_ROLES:
            qs = qs.filter(branch=request.user.branch)
        return qs.filter(client_key=key)

    def patch(self, request, key):
        key = _path_key(key)
        ser = ClientProfileSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        with transaction.atomic():
            bookings = list(self._bookings(request, key).select_for_update())
            if not bookings:
                raise NotFound("No client matches that link.")
            branch = bookings[0].branch
            actor = _desk_actor(request, branch)
            profile = {f: vd[f] for f in self.PROFILE_FIELDS if f in vd}
            if profile:
                # Bulk updates skip save(), so refresh each row's stored rollup
                # key here — rows under the same key can hold different values
                # for the untouched fields, so the key is recomputed per row.
                now = timezone.now()
                for b in bookings:
                    for f, v in profile.items():
                        setattr(b, f, v)
                    b.updated_at = now
                    b.client_key = _client_key_of(
                        b.guest_name, b.guest_phone, b.guest_email, b.guest_id_number
                    )
                Booking.objects.bulk_update(bookings, [*profile, "client_key", "updated_at"])
            # The rollup key is derived from the guest fields — an edit can move
            # the client to a new key, and their suspension and credit must
            # follow them.
            merged = {f: getattr(bookings[0], f) for f in self.PROFILE_FIELDS}
            merged.update(profile)
            new_key = _client_key_of(
                merged["guest_name"], merged["guest_phone"],
                merged["guest_email"], merged["guest_id_number"],
            )
            if new_key != key:
                ClientSuspension.objects.filter(branch=branch, key=key).update(key=new_key)
                Voucher.objects.filter(branch=branch, key=key).update(key=new_key)
            if "status" not in vd:
                susp = ClientSuspension.objects.filter(branch=branch, key=new_key).first()
                return Response({"key": new_key, "suspended": bool(susp), "reason": susp.reason if susp else ""})
            reason = (vd.get("reason") or "").strip()
            if vd["status"] == "suspended":
                susp, _ = ClientSuspension.objects.get_or_create(
                    branch=branch, key=new_key,
                    defaults={"reason": reason, "created_by": actor},
                )
                if reason and susp.reason != reason:
                    susp.reason = reason
                    susp.save(update_fields=["reason"])
                return Response({"key": new_key, "suspended": True, "reason": susp.reason})
            ClientSuspension.objects.filter(branch=branch, key=new_key).delete()
            return Response({"key": new_key, "suspended": False, "reason": ""})


def _clear_request_dict(r):
    """One client-clear request — who asked, why, the admin's decision, and
    the guest-details snapshot a cleared client keeps as their profile."""
    return {
        "id": r.id,
        "branch": r.branch_id,
        "branch_name": r.branch.name,
        "key": r.key,
        "name": r.guest_name,
        "phone": r.guest_phone,
        "email": r.guest_email,
        "id_type": r.guest_id_type,
        "id_number": r.guest_id_number,
        "nationality": r.guest_nationality,
        "notes": r.guest_notes,
        "reason": r.reason,
        "status": r.status,
        "requested_by": r.requested_by_id,
        "requested_by_name": r.requested_by.get_full_name() if r.requested_by_id else None,
        "decided_by_name": r.decided_by.get_full_name() if r.decided_by_id else None,
        "decided_at": r.decided_at,
        "cleared_at": r.cleared_at,
        "cleared_branches": r.cleared_branches,
        # The houses still holding the client's bookings — the admin checks
        # off which of them an approval should wipe.
        "stay_branches": [
            {"id": bid, "name": bname, "bookings": n}
            for bid, bname, n in (
                Booking.objects.filter(client_key=r.key)
                .values("branch_id", "branch__name")
                .annotate(n=Count("id"))
                .order_by("branch__name")
                .values_list("branch_id", "branch__name", "n")
            )
        ],
        "created_at": r.created_at,
    }


class ClientClearView(APIView):
    """Ask for a client's history to be wiped — the request snapshots the
    guest's details and records the reason, then waits for the branch
    manager's (or the admin's) approval before anything is erased."""

    permission_classes = [CanManageBookings]

    def post(self, request, key):
        key = _path_key(key)
        reason = (request.data.get("reason") or "").strip()
        if not reason:
            raise serializers.ValidationError({"reason": "Say why this client's history should be cleared."})
        bookings = Booking.objects.filter(client_key=key)
        if request.user.role in BNB_ROLES:
            # Company roles aren't allocated to a branch — the request files
            # under the house holding the client's latest stay, and that
            # branch's manager (or the admin) decides it.
            latest = bookings.select_related("branch").order_by("-start").first()
            branch = latest.branch if latest else None
        else:
            branch = request.user.branch
            if branch is None:
                raise serializers.ValidationError({"detail": "Your account isn't allocated to a branch yet."})
            latest = bookings.filter(branch=branch).order_by("-start").first()
        if latest is None:
            if request.user.role not in BNB_ROLES and bookings.exists():
                raise NotFound("This client's stays are all at other branches — their own branch files the reset.")
            if ClientClearRequest.objects.filter(key=key, status=ClientClearRequest.Status.APPROVED).exists():
                raise serializers.ValidationError({"detail": "This client's history was already cleared — there's nothing left to erase."})
            raise NotFound("No client matches that link.")
        if ClientClearRequest.objects.filter(
            branch=branch, key=key, status=ClientClearRequest.Status.PENDING
        ).exists():
            raise serializers.ValidationError({"detail": "A clear request for this client is already waiting for approval."})
        req = ClientClearRequest.objects.create(
            branch=branch, key=key, reason=reason,
            requested_by=_desk_actor(request, branch),
            guest_name=latest.guest_name, guest_phone=latest.guest_phone,
            guest_email=latest.guest_email, guest_id_type=latest.guest_id_type,
            guest_id_number=latest.guest_id_number,
            guest_nationality=latest.guest_nationality, guest_notes=latest.guest_notes,
        )
        return Response(_clear_request_dict(req), status=status.HTTP_201_CREATED)

    def delete(self, request, key):
        """Pull back a pending request — the desk withdraws it before the
        manager decides. The row stays on record as cancelled; a fresh
        request can be filed afterwards."""
        key = _path_key(key)
        qs = ClientClearRequest.objects.filter(
            key=key, status=ClientClearRequest.Status.PENDING
        )
        if request.user.branch_id is not None:
            qs = qs.filter(branch_id=request.user.branch_id)
        reqs = list(qs[:2])
        if not reqs:
            raise NotFound("No reset request is waiting on this client.")
        if len(reqs) > 1:
            raise serializers.ValidationError(
                {"detail": "Several branches have requests pending on this client — decide them from the requests queue."}
            )
        req = reqs[0]
        req.status = ClientClearRequest.Status.CANCELLED
        req.decided_by = _desk_actor(request, req.branch)
        req.decided_at = timezone.now()
        req.save(update_fields=["status", "decided_by", "decided_at"])
        return Response(_clear_request_dict(req))


class ClientClearRequestViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    """History-clear requests — the desk files them with a reason; the branch
    manager (or the admin) reads pending ones and approves or declines.
    Approving erases every booking and transaction under the key at the
    branch — the admin may widen the wipe to the branches they check; the
    guest's details survive on the request itself, so the client keeps a
    bare profile."""

    permission_classes = [CanManageBookings]
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        qs = ClientClearRequest.objects.select_related("branch", "requested_by", "decided_by")
        user = self.request.user
        if user.role not in BNB_ROLES:
            qs = qs.filter(branch=user.branch)
        if s := self.request.query_params.get("status"):
            qs = qs.filter(status=s)
        return qs[:200]

    def list(self, request, *args, **kwargs):
        return Response([_clear_request_dict(r) for r in self.get_queryset()])

    def _decide(self, request, pk, approve):
        """Decide a pending request — the admin decides anywhere and checks
        the branches to wipe (`branches` names them; the request's own branch
        is wiped when the list is absent); the branch manager decides for
        their own house only. Approving erases the client's bookings at the
        wiped branches; their details live on the request."""
        if request.user.role not in (User.Role.ADMIN, User.Role.BRANCH_MANAGER):
            raise PermissionDenied("Only the admin or the branch manager approves client clears.")
        wipe_names = None
        if approve and request.user.role == User.Role.ADMIN and "branches" in request.data:
            raw = request.data.get("branches")
            if not isinstance(raw, list) or not raw or any(not isinstance(x, str) or not x.strip() for x in raw):
                raise serializers.ValidationError({"branches": "Check at least one branch to wipe."})
            wipe_names = {x.strip() for x in raw}
        with transaction.atomic():
            req = get_object_or_404(
                ClientClearRequest.objects.select_for_update().select_related("branch"), pk=pk
            )
            if request.user.role == User.Role.BRANCH_MANAGER and req.branch_id != request.user.branch_id:
                raise PermissionDenied("Only the client's own branch manager approves its clears.")
            if req.status != ClientClearRequest.Status.PENDING:
                raise serializers.ValidationError({"detail": f"This request is already {req.status}."})
            actor = _desk_actor(request, req.branch)
            deleted = 0
            if approve:
                # Companions, packages, payments, corrections, vouchers and
                # the referral cascade off the bookings; tickets lose their link.
                qs = Booking.objects.filter(client_key=req.key)
                qs = qs.filter(branch__name__in=wipe_names) if wipe_names is not None else qs.filter(branch_id=req.branch_id)
                wiped = set(qs.values_list("branch_id", "branch__name").distinct())
                deleted, _ = qs.delete()
                now = timezone.now()
                req.cleared_at = now
                req.cleared_branches = sorted(n for _, n in wiped) or [req.branch.name]
                # Requests other branches had pending on the same client go
                # moot where the wipe already ran.
                if wiped:
                    ClientClearRequest.objects.filter(
                        key=req.key, status=ClientClearRequest.Status.PENDING,
                        branch_id__in={b for b, _ in wiped},
                    ).exclude(pk=req.pk).update(
                        status=ClientClearRequest.Status.CANCELLED,
                        decided_by=actor, decided_at=now,
                    )
            req.status = ClientClearRequest.Status.APPROVED if approve else ClientClearRequest.Status.DECLINED
            req.decided_by = actor
            req.decided_at = timezone.now()
            req.save(update_fields=["status", "decided_by", "decided_at", "cleared_at", "cleared_branches"])
        return Response({"request": _clear_request_dict(req), "deleted": deleted})

    @action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        return self._decide(request, pk, approve=True)

    @action(detail=True, methods=["post"])
    def decline(self, request, pk=None):
        return self._decide(request, pk, approve=False)


def _transfer_dict(r):
    """One advance-credit transfer — who offered, who's asked to take it, the
    stay it settles, and the decision."""
    return {
        "id": r.id,
        "branch": r.branch_id,
        "branch_name": r.branch.name,
        "booking": r.booking_id,
        "room_name": r.booking.room.name if r.booking.room_id else None,
        "from_key": r.from_key,
        "from_name": r.from_name,
        "to_key": r.to_key,
        "to_name": r.to_name,
        "to_phone": r.to_phone,
        "amount": str(r.amount),
        "status": r.status,
        "requested_by": r.requested_by_id,
        "requested_by_name": r.requested_by.get_full_name() if r.requested_by_id else None,
        "decided_by_name": r.decided_by.get_full_name() if r.decided_by_id else None,
        "decided_at": r.decided_at,
        "created_at": r.created_at,
    }


class CreditTransferViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    """Advance-credit offers between clients — a checkout's held advance
    parked as a pending transfer until the receiver decides. Accepting runs
    the giver's deferred checkout and keys the advance voucher on the
    receiver's rollup; declining leaves the giver in house with their money,
    and the desk can withdraw a waiting offer. `?to=`/`?from=` filter by
    client rollup key, `?status=` by state."""

    permission_classes = [CanManageBookings]
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        qs = CreditTransfer.objects.select_related(
            "branch", "booking__room", "requested_by", "decided_by")
        user = self.request.user
        if user.role not in BNB_ROLES:
            qs = qs.filter(branch=user.branch)
        if s := self.request.query_params.get("status"):
            qs = qs.filter(status=s)
        if k := self.request.query_params.get("to"):
            qs = qs.filter(to_key=k)
        if k := self.request.query_params.get("from"):
            qs = qs.filter(from_key=k)
        return qs

    def list(self, request, *args, **kwargs):
        return Response([_transfer_dict(r) for r in self.get_queryset()[:200]])

    def _decide(self, request, pk, status_):
        """Decline or withdraw a waiting offer — the stay keeps running."""
        with transaction.atomic():
            req = get_object_or_404(self.get_queryset().select_for_update(), pk=pk)
            if req.status != CreditTransfer.Status.PENDING:
                raise serializers.ValidationError({"detail": f"This transfer is already {req.status}."})
            req.status = status_
            req.decided_by = _desk_actor(request, req.branch)
            req.decided_at = timezone.now()
            req.save(update_fields=["status", "decided_by", "decided_at"])
        return Response(_transfer_dict(req))

    def _dead_offer(self, req, request, now, detail):
        """The offer can't run — the stay moved on or there's nothing left to
        move — so it cancels itself on the way out."""
        req.status = CreditTransfer.Status.CANCELLED
        req.decided_by = _desk_actor(request, req.branch)
        req.decided_at = now
        req.save(update_fields=["status", "decided_by", "decided_at"])
        return Response({"detail": detail, "request": _transfer_dict(req)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=["post"])
    def accept(self, request, pk=None):
        """The receiver takes the advance — the giver's deferred checkout runs
        now: the stay reprices to the nights slept, closes, and the money it
        still holds (up to the offered amount) lands as an advance voucher on
        the receiver's rollup key."""
        with transaction.atomic():
            req = get_object_or_404(self.get_queryset().select_for_update(), pk=pk)
            if req.status != CreditTransfer.Status.PENDING:
                raise serializers.ValidationError({"detail": f"This transfer is already {req.status}."})
            actor = _desk_actor(request, req.branch)
            booking = Booking.objects.select_for_update().get(pk=req.booking_id)
            now = timezone.now()
            if booking.status != Booking.Status.OCCUPIED:
                return self._dead_offer(
                    req, request, now,
                    f"The stay already {booking.get_status_display().lower()} — the offer is cancelled.")
            earned, settled, held = booking.settle_at(now)
            moved = min(req.amount, held)
            if moved <= 0:
                return self._dead_offer(
                    req, request, now,
                    "There's no advance left to move — the repriced bill ate it. The offer is cancelled.")
            _finish_checkout(booking, now, (req.to_key, req.to_name, req.to_phone, moved))
            req.status = CreditTransfer.Status.ACCEPTED
            req.decided_by = actor
            req.decided_at = now
            req.save(update_fields=["status", "decided_by", "decided_at"])
        _clear_prefetch(booking)
        return Response({
            "request": _transfer_dict(req),
            "moved": str(moved),
            "booking_status": booking.status,
        })

    @action(detail=True, methods=["post"])
    def decline(self, request, pk=None):
        return self._decide(request, pk, CreditTransfer.Status.DECLINED)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        """The desk pulls back a waiting offer — the giver's checkout can run
        again however they settle it."""
        return self._decide(request, pk, CreditTransfer.Status.CANCELLED)


class ReferralViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.UpdateModelMixin,
    viewsets.GenericViewSet,
):
    """Referrals are scoped to the caller's branch; Admin/IT Support see every
    referral. PATCH edits the referrer and the agreed voucher commission —
    a redeemed voucher is locked by the serializer."""

    permission_classes = [CanManageBookings]
    serializer_class = ReferralSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = Referral.objects.select_related(
            # booking__branch__settings too — the money properties
            # (bill_total → listed_only) read it per row.
            "branch", "booking", "booking__room", "booking__branch",
            "booking__branch__settings", "redeemed_by"
        ).prefetch_related(
            "booking__payments", "booking__companions__room",
            "booking__extra_packages", "payouts",
        )
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
        else:
            qs = qs.filter(branch=user.branch)
        qs = _range(self.request, qs, "created_at")
        # `?redeemed_from`/`?redeemed_to` bound by the redemption date — the
        # reports' "gifts handed over in the period" line.
        if redeemed_from := _parse_dt(self.request.query_params.get("redeemed_from")):
            qs = qs.filter(redeemed_at__gte=redeemed_from)
        if redeemed_to := _parse_dt(self.request.query_params.get("redeemed_to")):
            qs = qs.filter(redeemed_at__lte=redeemed_to)
        return _limit(self.request, qs) if self.action == "list" else qs

    @action(detail=True, methods=["post"])
    def redeem(self, request, pk=None):
        """Hand over the gift voucher — only once the referral has matured (client paid)."""
        referral = self.get_object()
        if referral.redeemed_at:
            raise serializers.ValidationError({"detail": "This voucher was already redeemed."})
        if referral.maturity != Referral.Maturity.MATURED:
            raise serializers.ValidationError({"detail": "This referral hasn't matured yet — the client hasn't paid in full."})
        referral.redeemed_at = timezone.now()
        referral.redeemed_by = _desk_actor(request, referral.branch)
        referral.save(update_fields=["redeemed_at", "redeemed_by"])
        return Response(self.get_serializer(referral).data)

    @action(detail=True, methods=["post"])
    def pay(self, request, pk=None):
        """Pay the referrer their matured commission — logged as a commission
        expense on the branch's open till, paid out through the chosen method."""
        referral = self.get_object()
        ser = ReferralPayoutSerializer(data=request.data, context={"referral": referral})
        ser.is_valid(raise_exception=True)
        if referral.maturity == Referral.Maturity.VOID:
            raise serializers.ValidationError({"detail": "This booking was cancelled — no commission is payable."})
        session = TillSession.objects.filter(branch=referral.branch, closed_at__isnull=True).first()
        if session is None:
            raise serializers.ValidationError({"detail": "The till is closed — open it on the Counter page before paying."})
        referral.record_payout(
            ser.validated_data["amount"], session,
            method=ser.validated_data["method"],
            created_by=_desk_actor(request, referral.branch),
        )
        return Response(self.get_serializer(referral).data)

    def perform_update(self, serializer):
        actor = _desk_actor(self.request, serializer.instance.branch)
        with transaction.atomic():
            referral = serializer.save()
            # A referral edit re-cross-checks the voucher like a booking save —
            # a re-rated commission claws back what it no longer earns, then
            # pays out what it newly owes through the open till.
            referral.clawback_overpaid()
            # The list prefetch still holds the pre-edit payouts — drop it so
            # the settle reads what the clawback left.
            referral.refresh_from_db()
            referral.auto_settle(created_by=actor)


class TicketViewSet(viewsets.ModelViewSet):
    """Tickets are scoped to the caller's branch; Admin/IT Support see every ticket."""

    permission_classes = [CanManageTickets]
    serializer_class = TicketSerializer
    parser_classes = [parsers.MultiPartParser, parsers.FormParser, parsers.JSONParser]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = Ticket.objects.select_related(
            "branch", "room", "booking", "reported_by", "assigned_to"
        ).prefetch_related("attachments", "items")
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
        else:
            qs = qs.filter(branch=user.branch)
        if statuses := self.request.query_params.get("status"):
            qs = qs.filter(status__in=statuses.split(","))
        return _limit(self.request, qs) if self.action == "list" else qs

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["user_branch"] = self.request.user.branch
        return ctx

    def perform_create(self, serializer):
        user = self.request.user
        branch = serializer.validated_data.get("branch") if user.role in BNB_ROLES else user.branch
        if branch is None:
            detail = "Pick a branch for this ticket." if user.role in BNB_ROLES else "Your account isn't allocated to a branch yet."
            raise serializers.ValidationError({"branch": detail})
        serializer.save(branch=branch, reported_by=_desk_actor(self.request, branch))

    def perform_update(self, serializer):
        # Branch roles can't move a ticket to another branch.
        if self.request.user.role not in BNB_ROLES:
            serializer.validated_data.pop("branch", None)
        _desk_actor(self.request, serializer.instance.branch)
        serializer.save()

    def perform_destroy(self, instance):
        _desk_actor(self.request, instance.branch)
        instance.delete()

    @action(detail=False, methods=["get"])
    def staff(self, request):
        """Active staff tickets can be assigned to — the caller's branch, or all branches for company roles."""
        user = request.user
        qs = User.objects.filter(status=User.Status.ACTIVE, reception_of__isnull=True).order_by("first_name", "last_name")
        if user.role in BNB_ROLES:
            if branch := request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
        else:
            qs = qs.filter(branch=user.branch)
        return Response([
            {"id": u.id, "name": u.get_full_name() or u.email, "role": u.get_role_display()}
            for u in qs
        ])


class _BranchRecordViewSet(viewsets.ModelViewSet):
    """Branch-scoped money records — expenses and stock purchases. Branch staff
    read their own branch's rows; company roles see everything (or ?branch=<id>)."""

    permission_classes = [CanManageAccounts]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = self.queryset
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
        else:
            qs = qs.filter(branch=user.branch)
        qs = _range(self.request, qs, "created_at")
        return _limit(self.request, qs) if self.action == "list" else qs

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["user_branch"] = self.request.user.branch
        return ctx

    def perform_create(self, serializer):
        user = self.request.user
        branch = serializer.validated_data.get("branch") if user.role in BNB_ROLES else user.branch
        if branch is None:
            detail = "Pick a branch for this record." if user.role in BNB_ROLES else "Your account isn't allocated to a branch yet."
            raise serializers.ValidationError({"branch": detail})
        # Money records land inside a till report, so they must belong to the
        # branch's currently open session.
        session = TillSession.objects.filter(branch=branch, closed_at__isnull=True).first()
        if session is None:
            raise serializers.ValidationError({"detail": "The till is closed — open it on the Counter page before registering."})
        record = serializer.save(branch=branch, created_by=_desk_actor(self.request, branch), session=session)
        Supplier.register(branch, record.supplier_name, getattr(record, "supplier_phone", ""))

    def _check_session_unlocked(self, record):
        """A record filed under a closed till session is locked — correcting
        it is the branch manager's job (they can edit or reopen the session)."""
        session = record.session
        if session is None or session.closed_at is None:
            return
        user = self.request.user
        if user.role not in BNB_ROLES and user.role != User.Role.BRANCH_MANAGER:
            raise PermissionDenied(
                "This record belongs to a closed till session — only the branch manager can change it."
            )

    def perform_update(self, serializer):
        # Branch roles can't move a record to another branch.
        if self.request.user.role not in BNB_ROLES:
            serializer.validated_data.pop("branch", None)
        self._check_session_unlocked(serializer.instance)
        _desk_actor(self.request, serializer.instance.branch)
        record = serializer.save()
        Supplier.register(record.branch, record.supplier_name, getattr(record, "supplier_phone", ""))

    def perform_destroy(self, instance):
        self._check_session_unlocked(instance)
        _desk_actor(self.request, instance.branch)
        instance.delete()


class SupplierViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    """Suppliers registered automatically by expense and stock records — the
    register popups autocomplete names and phones from this list."""

    permission_classes = [CanManageAccounts]
    serializer_class = SupplierSerializer
    http_method_names = ["get", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = Supplier.objects.all()
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
            return qs
        return qs.filter(branch=user.branch)


class ExpenseViewSet(_BranchRecordViewSet):
    """Branch expenses — category, name, amount, supplier, payment status."""

    serializer_class = ExpenseSerializer
    # `referral__booking__room` feeds `_expense_dict`'s referral_detail block —
    # the commission rows' client, house and receipt cells.
    queryset = Expense.objects.select_related("branch", "created_by", "referral__booking__room")


class StockPurchaseViewSet(_BranchRecordViewSet):
    """Stock bought from suppliers — supplier contact, item, buying price, payment status."""

    serializer_class = StockPurchaseSerializer
    queryset = StockPurchase.objects.select_related("branch", "created_by")


class KraCodeViewSet(mixins.ListModelMixin, mixins.CreateModelMixin, viewsets.GenericViewSet):
    """KRA transaction codes — one row per ledger transaction, keyed by
    (kind, record_id) so a single table covers payments, deposits, expenses,
    stock buys and till drawings. POST upserts the record's code; a blank
    `code` clears it. The branch is read off the target record, never
    trusted from the request."""

    permission_classes = [CanManageAccounts]
    http_method_names = ["get", "post", "head", "options"]

    # kind → (model, relation path from the record to its Branch)
    _RECORD_MODELS = {
        KraCode.Kind.PAYMENT: (BookingPayment, "booking__branch"),
        KraCode.Kind.DEPOSIT: (Booking, "branch"),
        KraCode.Kind.EXPENSE: (Expense, "branch"),
        KraCode.Kind.STOCK: (StockPurchase, "branch"),
        KraCode.Kind.DRAWING: (TillDrawing, "session__branch"),
    }

    def get_queryset(self):
        user = self.request.user
        qs = KraCode.objects.select_related("created_by", "updated_by")
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
        else:
            qs = qs.filter(branch=user.branch)
        if kind := self.request.query_params.get("kind"):
            qs = qs.filter(kind=kind)
        return qs

    def list(self, request, *args, **kwargs):
        # Codes are small — the accounts page merges them client-side over
        # the period's transactions, so the whole branch set comes back.
        return Response([_kracode_dict(k) for k in self.get_queryset()[:2000]])

    def create(self, request, *args, **kwargs):
        ser = KraCodeWriteSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        model, branch_path = self._RECORD_MODELS[vd["kind"]]
        record = model.objects.select_related(branch_path).filter(pk=vd["record_id"]).first()
        if record is None:
            raise serializers.ValidationError({"record_id": "Transaction not found."})
        branch = record
        for hop in branch_path.split("__"):
            branch = getattr(branch, hop)
        user = request.user
        if user.role not in BNB_ROLES and branch != user.branch:
            raise PermissionDenied("That transaction belongs to another branch.")
        actor = _desk_actor(request, branch)
        code = vd["code"].strip()
        if not code:
            # Blank clears the code — the row itself goes away.
            KraCode.objects.filter(kind=vd["kind"], record_id=vd["record_id"]).delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        with transaction.atomic():
            row, created = KraCode.objects.select_for_update().get_or_create(
                kind=vd["kind"], record_id=vd["record_id"],
                defaults={"branch": branch, "code": code, "created_by": actor, "updated_by": actor},
            )
            if not created:
                row.branch = branch
                row.code = code
                row.updated_by = actor
                row.save(update_fields=["branch", "code", "updated_by", "updated_at"])
        return Response(_kracode_dict(row))


class TillViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """The branch's day session — open it to start the day, register drawings,
    end it at the branch's closing time with each channel's counted cash. Every
    receptionist works the same session; each record files under the member who
    did it, so the report per member comes from `created_by`, not the session.
    Each session's report (cash in, drawings, expected, over/short) is computed
    by the serializer. Sessions are branch-scoped like other records."""

    permission_classes = [CanManageAccounts]
    serializer_class = TillSessionSerializer
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    # Any desk member can fix the opening figures while the session is still
    # open; once it's closed only the branch manager can change it — closing
    # counts included.
    _EDITABLE_OPEN = {"opening_float", "opening_mpesa", "opening_card", "note"}
    _EDITABLE_MANAGER = _EDITABLE_OPEN | {"closing_count", "closing_mpesa", "closing_card", "closing_note"}

    def get_queryset(self):
        user = self.request.user
        qs = TillSession.objects.select_related(
            "branch", "branch__settings", "opened_by", "closed_by"
        )
        if self.action in ("list", "retrieve"):
            # Only the serialized-history actions walk the related collections —
            # `current` and the write actions answer from the session row alone,
            # so prefetching there was three wasted queries per poll.
            qs = qs.prefetch_related(
                "drawings__created_by", "expenses__created_by", "stock_purchases__created_by"
            )
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
        else:
            qs = qs.filter(branch=user.branch)
        # `?from`/`?to` keep only sessions overlapping the window — report pages
        # pass their period instead of loading the full history. An open
        # session's window runs to now, so `closed_at ?? opened_at` is checked.
        params = self.request.query_params
        if to := _parse_dt(params.get("to")):
            qs = qs.filter(opened_at__lte=to)
        if frm := _parse_dt(params.get("from")):
            # A still-open session's window runs to now — it overlaps the
            # period whatever its open time, so it always survives `from`.
            qs = qs.filter(Q(closed_at__gte=frm) | Q(closed_at__isnull=True))
        # Popups only need the open session — `?open=1` skips the history.
        if params.get("open"):
            qs = qs.filter(closed_at__isnull=True)
        return _limit(self.request, qs)

    _CHANNELS = (
        (BookingPayment.Method.CASH, "cash"),
        (BookingPayment.Method.MPESA, "mpesa"),
        (BookingPayment.Method.VISA, "card"),
    )

    def list(self, request, *args, **kwargs):
        """Sessions with their per-channel payment totals. The totals used to be
        six correlated subqueries per session — that re-scanned the payments
        table ~1500x per page once sessions accumulated. A branch's sessions
        never overlap, so one pass over its payments buckets them instead."""
        sessions = list(self.filter_queryset(self.get_queryset()))
        self._bucket_channel_totals(sessions)
        serializer = self.get_serializer(sessions, many=True)
        return Response(serializer.data)

    def _bucket_channel_totals(self, sessions):
        """Attach `_cash_in`/`_mpesa_in`/`_card_in` (+ counts) onto each
        session — the same attributes the serializer's channel getters look
        for."""
        by_branch = {}
        for s in sessions:
            by_branch.setdefault(s.branch_id, []).append(s)
        now = timezone.now()
        for branch_id, group in by_branch.items():
            group.sort(key=lambda s: s.opened_at)
            first_open = group[0].opened_at
            # All methods load — the advances memo also counts prepaid money
            # that arrived outside the till channels (bank/other). Nulled
            # payments load too: the totals skip them below, but the record
            # still marks the session as having seen business.
            pays = sorted(
                BookingPayment.objects.filter(
                    booking__branch_id=branch_id,
                    created_at__gte=first_open,
                ).values_list("method", "created_at", "amount", "prepayment", "paid_at", "booking__actual_end", "voided_at"),
                key=lambda p: p[1],
            )
            times = [p[1] for p in pays]
            # Room sales in the period — a booking taken inside a session's
            # window makes it a used session, whatever the booking's status.
            books = sorted(
                Booking.objects.filter(
                    branch_id=branch_id, created_at__gte=first_open,
                ).values_list("created_at", flat=True)
            )
            book_times = books
            # Legacy deposits recorded in the period — the other half of
            # advances collected, like the money-flow report's.
            deps = sorted(
                Booking.objects.filter(
                    branch_id=branch_id, deposit__gt=0, created_at__gte=first_open,
                ).values_list("created_at", "deposit"),
                key=lambda d: d[0],
            )
            dep_times = [d[0] for d in deps]
            # Stays checked out still owing — the client credit each session
            # left unpaid (a settled balance flips back to completed).
            owed = sorted(
                (b.actual_end, b.due_total)
                for b in Booking.objects.filter(
                    branch_id=branch_id, status=Booking.Status.CREDIT,
                    actual_end__gte=first_open,
                ).select_related(
                    "room", "branch", "branch__settings"
                ).prefetch_related(
                    "payments", "extra_packages", "companions__room"
                )
            )
            owed_times = [o[0] for o in owed]
            # Kiosk takings — held at the kiosk, never through the till.
            ksales = sorted(
                KioskReceipt.objects.filter(
                    branch_id=branch_id, created_at__gte=first_open,
                ).values_list("created_at", "total"),
                key=lambda k: k[0],
            )
            ks_times = [k[0] for k in ksales]
            # A branch counting withdrawals as cash buckets them with it —
            # the same fold the serializer's `_payments` applies. Constant per
            # branch — resolve once, not per session.
            wd_cash = _withdrawal_as_cash(group[0].branch)
            for s in group:
                # Sessions don't overlap, so each window is one slice of the
                # sorted payments — bisect it instead of scanning every row.
                end = s.closed_at or now
                window = pays[bisect_left(times, s.opened_at):bisect_left(times, end)]
                for method, name in self._CHANNELS:
                    # Refunds file as negative payment rows — money handed
                    # back, not received — so they never count in. Neither do
                    # nulled payments.
                    sel = [
                        p for p in window
                        if (p[0] == method or (wd_cash and name == "cash" and p[0] == BookingPayment.Method.WITHDRAWAL))
                        and p[2] >= 0
                        and p[6] is None
                    ]
                    setattr(s, f"_{name}_in", sum((p[2] for p in sel), Decimal(0)))
                    setattr(s, f"_{name}_in_count", len(sel))
                    # The channel's slice of `credit_paid` — its payments
                    # stamped after the stay's checkout.
                    setattr(s, f"_{name}_credit_paid", sum(
                        (p[2] for p in sel if p[5] is not None and (p[4] or p[1]) > p[5]),
                        Decimal(0),
                    ))
                dep_slice = deps[bisect_left(dep_times, s.opened_at):bisect_left(dep_times, end)]
                s._advance_in = (
                    sum((p[2] for p in window if p[3] and p[6] is None), Decimal(0))
                    + sum((d[1] for d in dep_slice), Decimal(0))
                )
                owed_slice = owed[bisect_left(owed_times, s.opened_at):bisect_left(owed_times, end)]
                s._credit_due = sum((o[1] for o in owed_slice), Decimal(0))
                # Credit settled in the window — payments stamped after the
                # stay's checkout (a completed stay takes no payments).
                s._credit_paid = sum(
                    (p[2] for p in window if p[2] >= 0 and p[6] is None and p[5] is not None and (p[4] or p[1]) > p[5]),
                    Decimal(0),
                )
                ks_slice = ksales[bisect_left(ks_times, s.opened_at):bisect_left(ks_times, end)]
                s._kiosk_in = sum((k[1] for k in ks_slice), Decimal(0))
                # A session that saw no business at all — no room sale or
                # payment inside its window (nulled ones still count), no
                # drawing, spend or kiosk sale — is the only deletable one.
                book_slice = books[bisect_left(book_times, s.opened_at):bisect_left(book_times, end)]
                s._deletable = not (
                    window or book_slice or ks_slice
                    or s.drawings.all() or s.expenses.all() or s.stock_purchases.all()
                )

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["user_branch"] = self.request.user.branch
        return ctx

    def _branch(self, request):
        user = request.user
        if user.role in BNB_ROLES:
            raw = request.data.get("branch")
            if not raw:
                raise serializers.ValidationError({"branch": "Pick a branch."})
            branch = Branch.objects.filter(pk=raw).first()
            if branch is None:
                raise NotFound("That branch doesn't exist.")
            return branch
        if user.branch_id is None:
            raise serializers.ValidationError({"detail": "Your account isn't allocated to a branch yet."})
        return user.branch

    @staticmethod
    def _clock_in(user):
        """Opening the till is the cashier's clock-in — best effort: when today's
        attendance is already on record (on shift or shift done) it's left alone,
        so a second session never rewrites the first shift."""
        today = timezone.localdate()
        record = Attendance.objects.filter(employee=user, date=today).first()
        if record and (record.clock_in or record.clock_out):
            return
        now = timezone.localtime().time().replace(microsecond=0)
        if record:
            record.clock_in = now
            if record.status in (Attendance.Status.ABSENT, Attendance.Status.OFF):
                record.status = Attendance.Status.PRESENT
            record.save(update_fields=["clock_in", "status"])
        else:
            Attendance.objects.create(
                employee=user, date=today, clock_in=now,
                status=Attendance.Status.PRESENT, recorded_by=user,
            )

    @staticmethod
    def _clock_out(branch, actor):
        """Ending the day ends the desk shift — only the branch's receptionists
        still clocked in get stamped out at the close, the confirmer included
        when they are one. Every other role keeps its own attendance; the
        shared desk account isn't a member and never has a shift."""
        Attendance.objects.filter(
            Q(employee__branch=branch) | Q(employee=actor),
            employee__role=User.Role.BRANCH_RECEPTIONIST,
            employee__reception_of__isnull=True,
            date=timezone.localdate(), clock_in__isnull=False, clock_out__isnull=True,
        ).update(clock_out=timezone.localtime().time().replace(microsecond=0))

    @action(detail=False, methods=["post"])
    def open(self, request):
        """Start the branch's day — open the session with a starting float.
        One open session per branch at a time."""
        branch = self._branch(request)
        if TillSession.objects.filter(branch=branch, closed_at__isnull=True).exists():
            raise serializers.ValidationError({"detail": "The day session is already open — end it first."})
        # Starting the day is the opening receptionist's clock-in — the front
        # desk keys their staff code so the day is opened under their name
        # even on a shared desk login.
        actor = _clock_actor(request, branch)
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            serializer.save(branch=branch, opened_by=request.user)
            if getattr(actor, "reception_of_id", None) is None:
                self._clock_in(actor)
            # Commission that matured while the drawer was shut stayed payable
            # but unpaid — opening the till pays out whatever each voucher
            # still owes, a balance settled after checkout included.
            for referral in Referral.objects.filter(branch=branch, auto_payout=True):
                referral.auto_settle(created_by=actor)
        return Response(serializer.data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def close(self, request, pk=None):
        """End the branch's day with each channel's counted total. The day only
        ends once the closing time set in branch settings has been reached —
        the branch manager may end it early."""
        session = self.get_object()
        if session.closed_at:
            raise serializers.ValidationError({"detail": "This day session is already closed."})
        ends_at = getattr(getattr(session.branch, "settings", None), "closes_at", None)
        if ends_at and not self._is_manager(request.user):
            now = timezone.localtime()
            bound = now.replace(hour=ends_at.hour, minute=ends_at.minute, second=ends_at.second, microsecond=0)
            # A session opened before today's bound closes at bound; one still
            # open from an earlier day is already past its own bound.
            if session.opened_at.date() == now.date() and now < bound:
                raise serializers.ValidationError(
                    {"detail": f"The day can't be ended before the branch's {ends_at:%H:%M} closing time."}
                )
        closing = TillCloseSerializer(data=request.data)
        closing.is_valid(raise_exception=True)
        with transaction.atomic():
            session.closing_count = closing.validated_data["closing_count"]
            session.closing_mpesa = closing.validated_data.get("closing_mpesa")
            session.closing_card = closing.validated_data.get("closing_card")
            session.closing_note = closing.validated_data.get("closing_note", "")
            actor = _clock_actor(request, session.branch)
            session.closed_by = actor
            session.closed_at = timezone.now()
            session.save(update_fields=["closing_count", "closing_mpesa", "closing_card", "closing_note", "closed_by", "closed_at"])
            self._clock_out(session.branch, actor)
        return Response(self.get_serializer(session).data)

    @staticmethod
    def _is_manager(user):
        return user.role in BNB_ROLES or user.role == User.Role.BRANCH_MANAGER

    def partial_update(self, request, pk=None):
        """Correct a session's figures — any receptionist fixes the opening
        balances and note while the day is still open; once it's closed
        only the branch manager can change it, closing counts included."""
        session = self.get_object()
        user = request.user
        if self._is_manager(user):
            allowed = self._EDITABLE_MANAGER
        elif user.role == User.Role.BRANCH_RECEPTIONIST or user.reception_of_id == session.branch_id:
            if session.closed_at:
                raise PermissionDenied("This day session is closed — only the branch manager can change it.")
            if set(request.data) - self._EDITABLE_OPEN:
                raise PermissionDenied("On the open day session you can only correct the opening balances and the note.")
            allowed = self._EDITABLE_OPEN
        else:
            raise PermissionDenied("You can't change this day session.")
        data = {k: v for k, v in request.data.items() if k in allowed}
        if not data:
            raise serializers.ValidationError({"detail": "Nothing to update."})
        _desk_actor(request, session.branch)
        serializer = self.get_serializer(session, data=data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    @action(detail=True, methods=["post"])
    def reopen(self, request, pk=None):
        """Hand a closed session back to its cashier — only the branch manager
        can do it. The session opens again so its figures can be corrected and
        the till closed afresh; blocked while another session is open."""
        session = self.get_object()
        if not self._is_manager(request.user):
            raise PermissionDenied("Only the branch manager can reopen a closed till.")
        if not session.closed_at:
            raise serializers.ValidationError({"detail": "This till session is still open."})
        if TillSession.objects.filter(branch=session.branch, closed_at__isnull=True).exists():
            raise serializers.ValidationError({"detail": "Another till session is already open at this branch — close it first."})
        session.closed_at = None
        session.closed_by = None
        _desk_actor(request, session.branch)
        session.save(update_fields=["closed_at", "closed_by"])
        return Response(self.get_serializer(session).data)

    def destroy(self, request, pk=None):
        """Remove a session that saw no business — no room sale, payment,
        drawing, spend or kiosk sale inside its window. Only the branch
        manager can drop a session; the list's `deletable` flag hides the
        action for sessions with transactions."""
        session = self.get_object()
        if not self._is_manager(request.user):
            raise PermissionDenied("Only the branch manager can delete a till session.")
        _desk_actor(request, session.branch)
        if session.has_activity():
            raise serializers.ValidationError(
                {"detail": "This till session has room sales or transactions — it can't be deleted."}
            )
        session.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @staticmethod
    def _light(session):
        """The live session's status without the report numbers — the desk gate
        polls this on a timer, so it skips the list endpoint's aggregation."""
        return {
            "id": session.pk,
            "opened_by": session.opened_by_id,
            "opened_by_name": session.opened_by.get_full_name() if session.opened_by_id else None,
            "opened_at": session.opened_at,
            "closed_at": session.closed_at,
        }

    @action(detail=False, methods=["get"])
    def current(self, request):
        """The branch's open day session as a light status — null when closed."""
        session = self.get_queryset().filter(closed_at__isnull=True).first()
        if session is None:
            return JsonResponse(None, safe=False)
        return Response(self._light(session))

    @action(detail=False, methods=["get"])
    def staff(self, request):
        """The members a report's staff filter can pick — every record files
        under the member whose staff code approved it, so shared desk accounts
        are excluded and the list holds only the people a `created_by` can
        name. Branch roles get their own branch; company roles pass ?branch=
        (or get everyone when viewing all branches). ?session=<id> narrows the
        list to the members who actually filed records inside that session's
        window — suspended members stay listed so their filings keep a name.
        Each row also carries `records` (how many report records attributed to
        the member) and `contribution` (the money they handled) inside the
        window — the session's own bounds, or the ?from=&to= the caller names
        ('All sessions' reports span the period's first open to now) — which
        printed reports turn into the participant line under the title."""
        from hr.serializers import EmployeeBriefSerializer
        user = request.user
        stats = {}
        if sid := request.query_params.get("session"):
            session = get_object_or_404(self.get_queryset(), pk=sid)
            stats = self._participant_stats(
                (session.opened_at, session.closed_at or timezone.now()),
                session.branch_id,
                TillDrawing.objects.filter(session=session),
            )
            qs = User.objects.filter(reception_of__isnull=True, pk__in=set(stats))
        else:
            qs = User.objects.filter(status=User.Status.ACTIVE, reception_of__isnull=True)
            branch_id = None
            if user.role in BNB_ROLES:
                if branch := request.query_params.get("branch"):
                    branch_id = int(branch)
                    qs = qs.filter(branch_id=branch_id)
            else:
                qs = qs.filter(branch=user.branch)
                branch_id = user.branch_id
            start = parse_datetime(request.query_params.get("from") or "")
            end = parse_datetime(request.query_params.get("to") or "")
            if start and end:
                if timezone.is_naive(start):
                    start = timezone.make_aware(start)
                if timezone.is_naive(end):
                    end = timezone.make_aware(end)
                stats = self._participant_stats(
                    (start, end),
                    branch_id,
                    TillDrawing.objects.filter(
                        created_at__range=(start, end),
                        **({"session__branch_id": branch_id} if branch_id else {}),
                    ),
                )
        qs = qs.order_by("first_name", "last_name")
        data = list(EmployeeBriefSerializer(qs, many=True).data)
        # Filers missing from the pick list — a suspended member in a
        # 'All sessions' window, say — still get a row so the printed
        # participant line can name everyone who touched the money.
        missing = [uid for uid in stats if uid not in {row["id"] for row in data}]
        if missing:
            data += EmployeeBriefSerializer(
                User.objects.filter(reception_of__isnull=True, pk__in=missing).order_by("first_name", "last_name"), many=True
            ).data
        for row in data:
            s = stats.get(row["id"], {"records": 0, "money": Decimal("0")})
            row["records"] = s["records"]
            row["contribution"] = str(s["money"])
        return Response(data)

    @staticmethod
    def _participant_stats(win, branch_id, drawings):
        """Per-member participation inside a report window — `records` counts
        the rows attributing to them and `money` sums what those rows moved,
        the figures behind the staff pick's options and the printed
        participant line's shares. Rows attribute to `created_by`/
        `redeemed_by`/`corrected_by`; a referral or voucher row attributes to
        its booking's creator too, and a booking row to whoever booked the
        overlapping stay. `drawings` scopes the till drawings — a picked
        session's own list, or the window's when reports span all sessions."""
        start, end = win
        stats = defaultdict(lambda: {"records": 0, "money": Decimal("0")})
        seen = defaultdict(set)
        branch = {"branch_id": branch_id} if branch_id else {}
        via_booking = {"booking__branch_id": branch_id} if branch_id else {}
        via_payment = {"payment__booking__branch_id": branch_id} if branch_id else {}

        def collect(kind, qs, *fields):
            for field in fields:
                for pk, uid in qs.values_list("pk", field):
                    if uid and (kind, pk) not in seen[uid]:
                        seen[uid].add((kind, pk))
                        stats[uid]["records"] += 1

        def money(qs, amount="amount"):
            for uid, m in qs.values_list("created_by", amount):
                if uid and m:
                    stats[uid]["money"] += abs(m)

        collect("activity", RoomActivity.objects.filter(created_at__range=win, **branch), "created_by")
        collect("booking", Booking.objects.filter(created_at__range=win, **branch), "created_by")
        collect("stay", Booking.objects.filter(start__lt=end, end__gt=start, **branch), "created_by")
        collect("payment", BookingPayment.objects.filter(created_at__range=win, **via_booking), "created_by")
        collect("correction", BookingPaymentCorrection.objects.filter(created_at__range=win, **via_payment), "corrected_by")
        collect("referral", Referral.objects.filter(redeemed_at__range=win, **branch), "redeemed_by", "booking__created_by")
        collect("voucher", Voucher.objects.filter(redeemed_at__range=win, **branch), "redeemed_by", "booking__created_by")
        collect("suspension", ClientSuspension.objects.filter(created_at__range=win, **branch), "created_by")
        collect("expense", Expense.objects.filter(created_at__range=win, **branch), "created_by")
        collect("stock", StockPurchase.objects.filter(created_at__range=win, **branch), "created_by")
        collect("drawing", drawings, "created_by")
        collect("kiosk-sale", KioskReceipt.objects.filter(created_at__range=win, **branch), "created_by")
        collect("kiosk-buy", KioskPurchase.objects.filter(created_at__range=win, **branch), "created_by")
        collect("kra", KraCode.objects.filter(created_at__range=win, **branch), "created_by")

        # Money handled — live payment legs in either direction (a refund leg
        # counts as money moved), registration deposits, spend actually paid
        # out, the till's drawings and the kiosk's sales and restocks.
        money(BookingPayment.objects.filter(created_at__range=win, voided_at__isnull=True, **via_booking))
        money(Booking.objects.filter(created_at__range=win, deposit__gt=0, **branch), "deposit")
        money(Expense.objects.filter(created_at__range=win, payment_status=Expense.PaymentStatus.PAID, **branch))
        money(drawings)
        money(KioskReceipt.objects.filter(created_at__range=win, **branch), "total")
        money(KioskPurchase.objects.filter(created_at__range=win, **branch), "amount_paid")
        for uid, price, qty in StockPurchase.objects.filter(
            created_at__range=win, payment_status=StockPurchase.PaymentStatus.PAID, **branch
        ).values_list("created_by", "unit_price", "quantity"):
            if uid and price:
                stats[uid]["money"] += price * qty
        return stats

    @action(detail=True, methods=["post"])
    def drawings(self, request, pk=None):
        """Register money taken out of the till — the session must still be open.
        Accepts one drawing object or a list (one entry per channel, saved
        atomically so a multi-channel drop can't half-save)."""
        session = self.get_object()
        if session.closed_at:
            raise serializers.ValidationError({"detail": "This till session is closed — open a new one to draw."})
        many = isinstance(request.data, list)
        if many and not request.data:
            raise serializers.ValidationError({"detail": "Send at least one drawing."})
        serializer = TillDrawingSerializer(data=request.data, many=many)
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            serializer.save(session=session, created_by=_desk_actor(request, session.branch))
        return Response(serializer.data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["patch", "delete"], url_path=r"drawings/(?P<drawing_id>[^/.]+)")
    def drawing(self, request, pk=None, drawing_id=None):
        """Correct or remove one drawing — any receptionist while the day is
        still open; once it's closed, only the branch manager can touch it."""
        session = self.get_object()
        drawing = get_object_or_404(session.drawings.all(), pk=drawing_id)
        user = request.user
        if not self._is_manager(user) and not (
            (user.role == User.Role.BRANCH_RECEPTIONIST or user.reception_of_id == session.branch_id)
            and session.closed_at is None
        ):
            raise PermissionDenied(
                "Only the desk can change a drawing — once the day session is closed it's the branch manager's job."
            )
        _desk_actor(request, session.branch)
        if request.method == "DELETE":
            drawing.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        serializer = TillDrawingSerializer(drawing, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)


class KioskItemViewSet(viewsets.ModelViewSet):
    """Kiosk items are scoped to the caller's branch; Admin/IT Support see every item."""

    permission_classes = [CanManageKioskItems]
    serializer_class = KioskItemSerializer
    parser_classes = [parsers.MultiPartParser, parsers.FormParser, parsers.JSONParser]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = KioskItem.objects.select_related("branch", "created_by")
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
            return qs
        return qs.filter(branch=user.branch)

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["user_branch"] = self.request.user.branch
        return ctx

    def perform_create(self, serializer):
        user = self.request.user
        branch = serializer.validated_data.get("branch") if user.role in BNB_ROLES else user.branch
        if branch is None:
            detail = "Pick a branch for this item." if user.role in BNB_ROLES else "Your account isn't allocated to a branch yet."
            raise serializers.ValidationError({"branch": detail})
        serializer.save(branch=branch, created_by=user)

    def perform_update(self, serializer):
        # Branch roles can't move an item to another branch.
        if self.request.user.role not in BNB_ROLES:
            serializer.validated_data.pop("branch", None)
        serializer.save()


class KioskMovementViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    """The kiosk stock ledger — one row per stock change on an item. POST
    records a manual adjustment (a restock or a non-sale stock out); sales
    are made through the receipts endpoint so every sale issues a receipt."""

    permission_classes = [CanSellKiosk]
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = KioskMovement.objects.select_related("item", "item__branch", "receipt", "created_by")
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(item__branch_id=branch)
        else:
            qs = qs.filter(item__branch=user.branch)
        params = self.request.query_params
        if item := params.get("item"):
            qs = qs.filter(item_id=item)
        if kind := params.get("kind"):
            qs = qs.filter(kind=kind)
        if reason := params.get("reason"):
            qs = qs.filter(reason=reason)
        return _limit(self.request, _range(self.request, qs, "created_at"))

    def get_serializer_class(self):
        return KioskMoveSerializer if self.action == "create" else KioskMovementSerializer

    def create(self, request, *args, **kwargs):
        ser = KioskMoveSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        vd = ser.validated_data
        user = request.user
        with transaction.atomic():
            # Branch users can only move their own branch's stock; the row lock
            # serialises concurrent moves so the balance can never go negative.
            item = get_object_or_404(
                KioskItem.objects.select_for_update(), pk=vd["item"].pk,
                **({} if user.role in BNB_ROLES else {"branch": user.branch}),
            )
            actor = _desk_actor(request, item.branch)
            qty = vd["quantity"]
            if vd["kind"] == KioskMovement.Kind.OUT and item.quantity < qty:
                raise serializers.ValidationError({"quantity": f"Only {item.quantity} of {item.name} in stock."})
            item.quantity += qty if vd["kind"] == KioskMovement.Kind.IN else -qty
            item.save(update_fields=["quantity", "updated_at"])
            move = KioskMovement.objects.create(
                item=item, kind=vd["kind"], reason=vd["reason"], quantity=qty,
                balance_after=item.quantity, note=vd.get("note", ""), created_by=actor,
            )
        return Response(KioskMovementSerializer(move).data, status=status.HTTP_201_CREATED)


class KioskReceiptViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    """Kiosk sale receipts — creating one writes the sale lines as stock-out
    movements and decrements the items' levels in the same transaction."""

    permission_classes = [CanSellKiosk]
    serializer_class = KioskReceiptSerializer
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = KioskReceipt.objects.select_related("branch", "created_by").prefetch_related("lines__item")
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
        else:
            qs = qs.filter(branch=user.branch)
        return _limit(self.request, _range(self.request, qs, "created_at"))

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["user_branch"] = self.request.user.branch
        return ctx

    def perform_create(self, serializer):
        user = self.request.user
        branch = serializer.validated_data.get("branch") if user.role in BNB_ROLES else user.branch
        if branch is None:
            detail = "Pick a branch for this sale." if user.role in BNB_ROLES else "Your account isn't allocated to a branch yet."
            raise serializers.ValidationError({"branch": detail})
        serializer.save(branch=branch)


class KioskPurchaseViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    """Kiosk stock-in deliveries — one supplier purchase carrying several item
    lines, each with a buying price. Creating one writes restock lines to the
    stock ledger, lifts the items' levels and remembers the supplier for
    autocomplete — all in the same transaction."""

    permission_classes = [CanSellKiosk]
    serializer_class = KioskPurchaseSerializer
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = KioskPurchase.objects.select_related("branch", "created_by").prefetch_related("lines__item")
        if user.role in BNB_ROLES:
            if branch := self.request.query_params.get("branch"):
                qs = qs.filter(branch_id=branch)
        else:
            qs = qs.filter(branch=user.branch)
        return _limit(self.request, _range(self.request, qs, "created_at"))

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["user_branch"] = self.request.user.branch
        return ctx

    def perform_create(self, serializer):
        user = self.request.user
        branch = serializer.validated_data.get("branch") if user.role in BNB_ROLES else user.branch
        if branch is None:
            detail = "Pick a branch for this purchase." if user.role in BNB_ROLES else "Your account isn't allocated to a branch yet."
            raise serializers.ValidationError({"branch": detail})
        # `created_by` names the staff member whose code approved the delivery —
        # the serializer files its restock movements under them too.
        record = serializer.save(branch=branch, created_by=_desk_actor(self.request, branch))
        Supplier.register(branch, record.supplier_name, record.supplier_phone)


# ── Data reset ────────────────────────────────────────────────────────────
# The admin's reset page wipes branch data in selectable groups — every
# client at once, one client's records only, or the branch's transaction
# ledgers. Groups delete leaf-first in a fixed order: linked records picked
# on their own (a voucher, a referral) go before the stays that would have
# cascaded them, so each group's count lands where the admin checked it.
# Records the wipe leaves behind lose their links to it — SET_NULL clears
# ticket → booking and expense → referral/session — while rows the model
# tethers tighter (an activity's expenses, a booking's whole history)
# cascade with their parent.

# Groups a single client's reset can pick from — everything hangs off their
# rollup key, scoped to the chosen branch (or chain-wide on 'all').
CLIENT_RESET_GROUPS = ("transfers", "referrals", "vouchers", "suspensions", "clear_requests", "payments", "stays")
# Branch-wide operation ledgers — only pickable on a whole-branch reset.
BRANCH_RESET_GROUPS = ("expenses", "stock", "till", "kiosk", "tickets", "activities", "kra")
RESET_GROUPS = CLIENT_RESET_GROUPS + BRANCH_RESET_GROUPS

RESET_LABELS = {
    "stays": "Stays & bookings — guests, package sales, payments, the stay's referral, vouchers and transfers go with it",
    "payments": "Booking payments & their correction log — stays stay on record, the money trail is erased",
    "vouchers": "Client vouchers — held advances and credit the house owes",
    "referrals": "Referrals & gift vouchers — commission payouts already expensed keep their money record",
    "transfers": "Advance-credit transfers — pending and decided offers between clients",
    "suspensions": "Client suspensions — bars on new bookings",
    "clear_requests": "Client clear requests — pending asks and the wiped-client snapshots",
    "expenses": "Expenses — every money-out record",
    "stock": "Stock purchases — supplier deliveries",
    "till": "Till sessions & drawings — every opened/closed session and mid-session drawing",
    "kiosk": "Kiosk — items, sales receipts, purchases and the stock ledger",
    "tickets": "Tickets — with their line items and attachments",
    "activities": "Room activities — cleaning, repairs, setups; expenses logged under one go with it",
    "kra": "KRA transaction codes — the coding layer over the ledger",
}


def _reset_plan(branch, client_key, groups):
    """The querysets a reset deletes — [(group key, queryset)] in delete
    order. `branch=None` wipes chain-wide; `client_key` narrows the client
    groups to one rollup."""
    def bf(qs, field="branch"):
        return qs.filter(**{field: branch}) if branch else qs

    plan = []
    if "transfers" in groups:
        qs = bf(CreditTransfer.objects.all())
        plan.append(("transfers", qs.filter(Q(from_key=client_key) | Q(to_key=client_key)) if client_key else qs))
    if "referrals" in groups:
        qs = bf(Referral.objects.all())
        plan.append(("referrals", qs.filter(booking__client_key=client_key) if client_key else qs))
    if "vouchers" in groups:
        qs = bf(Voucher.objects.all())
        plan.append(("vouchers", qs.filter(key=client_key) if client_key else qs))
    if "suspensions" in groups:
        qs = bf(ClientSuspension.objects.all())
        plan.append(("suspensions", qs.filter(key=client_key) if client_key else qs))
    if "clear_requests" in groups:
        qs = bf(ClientClearRequest.objects.all())
        plan.append(("clear_requests", qs.filter(key=client_key) if client_key else qs))
    if "payments" in groups:
        payments = bf(BookingPayment.objects.all(), "booking__branch")
        corrections = bf(BookingPaymentCorrection.objects.all(), "payment__booking__branch")
        if client_key:
            payments = payments.filter(booking__client_key=client_key)
            corrections = corrections.filter(payment__booking__client_key=client_key)
        plan += [("payments", corrections), ("payments", payments)]
    if "stays" in groups:
        qs = bf(Booking.objects.all())
        plan.append(("stays", qs.filter(client_key=client_key) if client_key else qs))
    if "expenses" in groups:
        plan.append(("expenses", bf(Expense.objects.all())))
    if "stock" in groups:
        plan.append(("stock", bf(StockPurchase.objects.all())))
    if "till" in groups:
        plan += [
            ("till", bf(TillDrawing.objects.all(), "session__branch")),
            ("till", bf(TillSession.objects.all())),
        ]
    if "kiosk" in groups:
        plan += [
            ("kiosk", bf(KioskMovement.objects.all(), "item__branch")),
            ("kiosk", bf(KioskReceipt.objects.all())),
            ("kiosk", bf(KioskPurchase.objects.all())),
            ("kiosk", bf(KioskItem.objects.all())),
        ]
    if "tickets" in groups:
        plan += [
            ("tickets", bf(TicketItem.objects.all(), "ticket__branch")),
            ("tickets", bf(TicketAttachment.objects.all(), "ticket__branch")),
            ("tickets", bf(Ticket.objects.all())),
        ]
    if "activities" in groups:
        plan.append(("activities", bf(RoomActivity.objects.all())))
    if "kra" in groups:
        plan.append(("kra", bf(KraCode.objects.all())))
    return plan


def _reset_branch(value):
    """`branch` takes a branch id or 'all' — returns (Branch | None, display name)."""
    if str(value) == "all":
        return None, "all branches"
    if not str(value).isdigit():
        raise serializers.ValidationError({"branch": "Pass a branch id or 'all'."})
    branch = Branch.objects.filter(pk=value).first()
    if branch is None:
        raise serializers.ValidationError({"branch": "No branch with that id."})
    return branch, branch.name


class DataResetView(APIView):
    """Wipe branch data — preview on GET, execute on POST.

    GET `?branch=<id|all>&client=<key>` — every group valid in that scope with
    its live row count; the page renders its checkboxes and the preview from
    this one answer.

    POST `{branch: <id|'all'>, groups: [...], client?: key, confirm: name}` —
    deletes the checked groups inside one transaction. `confirm` must be the
    branch's name ('ALL' for the whole chain) so the click is deliberate.
    """

    permission_classes = [IsBnBStaff]

    def _scope(self, params):
        branch, branch_name = _reset_branch(params.get("branch"))
        client_key = (params.get("client") or "").strip() or None
        return branch, branch_name, client_key

    def get(self, request):
        branch, branch_name, client_key = self._scope(request.query_params)
        allowed = CLIENT_RESET_GROUPS if client_key else RESET_GROUPS
        counts = {}
        for key, qs in _reset_plan(branch, client_key, allowed):
            counts[key] = counts.get(key, 0) + qs.count()
        return Response({
            "branch_name": branch_name,
            "client": client_key,
            "groups": [
                {"key": key, "label": RESET_LABELS[key], "rows": counts[key]}
                for key in allowed if key in counts
            ],
        })

    def post(self, request):
        branch, branch_name, client_key = self._scope(request.data)
        groups = request.data.get("groups")
        if not isinstance(groups, list) or not groups:
            raise serializers.ValidationError({"groups": "Check at least one data group to reset."})
        allowed = set(CLIENT_RESET_GROUPS if client_key else RESET_GROUPS)
        bad = [g for g in groups if g not in allowed]
        if bad:
            raise serializers.ValidationError({"groups": f"Unknown or out-of-scope groups: {', '.join(map(str, bad))}."})
        expected = "ALL" if branch is None else branch.name
        if (request.data.get("confirm") or "").strip().upper() != expected.upper():
            raise serializers.ValidationError({"confirm": f"Type {expected} to confirm the reset."})
        deleted = {}
        with transaction.atomic():
            for key, qs in _reset_plan(branch, client_key, groups):
                n, _ = qs.delete()
                deleted[key] = deleted.get(key, 0) + n
        return Response({
            "branch_name": branch_name,
            "client": client_key,
            "groups": [
                {"key": key, "label": RESET_LABELS[key], "rows": deleted.get(key, 0)}
                for key in groups
            ],
        })
