from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch

from django.db.models import Sum
from django.utils import timezone
from rest_framework.test import APITestCase

from bnb.models import Booking, Expense, Referral, TillSession

from .test_change_room import make, make_branch
from .test_add_package import make_package
from bnb.models import Room, Voucher


def make_room(branch, name, price="5000", commission="500"):
    return Room.objects.create(branch=branch, name=name, room_type=Room.Type.TWIN, price=price, commission=commission)


class ReferralPayoutTests(APITestCase):
    """The check-in's commission payout choice — paid/partial/not-paid — and the
    auto-pay that settles the voucher as the client's later payments land."""

    def setUp(self):
        self.branch = make_branch("Payout House", "333333")
        self.recep = make("600600", branch=self.branch, first="Pol")
        self.room = make_room(self.branch, "Room 17", "5000", "500")
        TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        self.client.force_authenticate(self.recep)

    def book(self, **extra):
        payload = {
            "room": self.room.id, "guest_name": "Referred Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": (timezone.now() - timedelta(hours=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=2)).isoformat(),
            "referrer_name": "JANE MWANGI", "referrer_phone": "0722000000",
            **extra,
        }
        r = self.client.post("/api/bnb/bookings/", payload, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def pay(self, booking, **data):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/pay/", data, format="json")

    def test_paid_settles_matured_now(self):
        """'paid' hands over the whole voucher once the client's payment
        covers the room bill in full."""
        b = self.book(
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_payout_status="paid",
        )
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.payout_method, "cash")
        self.assertTrue(ref.auto_payout)
        expense = Expense.objects.get(referral=ref)
        # 500 commission × 3 nights — the full voucher.
        self.assertEqual(expense.amount, Decimal("1500.00"))
        self.assertEqual(expense.category, Expense.Category.COMMISSION)
        self.assertEqual(expense.method, "cash")
        self.assertEqual(ref.outstanding_commission, 0)

    def test_not_paid_then_auto_pays_later(self):
        """A guest paying day by day releases the commission day by day —
        every payment that covers another billed day's rate in full pays
        that day's share of the voucher out automatically through the
        referral's channel."""
        b = self.book(
            payments=[{"guest": 0, "amount": "0", "method": "later"}],
            referrer_payout_status="not_paid", referrer_payout_method="mpesa",
        )
        ref = Referral.objects.get(booking=b)
        self.assertFalse(Expense.objects.filter(referral=ref).exists())

        # One night's rate covered in full matures that day's share — the
        # remaining days stay owed until the money covers them too.
        r = self.pay(b, amount="5000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["commission_paid"], "500.00")
        expense = Expense.objects.get(referral=ref)
        self.assertEqual(expense.amount, Decimal("500.00"))
        self.assertEqual(expense.method, "mpesa")
        ref.refresh_from_db()
        self.assertEqual(ref.outstanding_commission, Decimal("0.00"))

        # Covering the last two days at once releases their share via
        # M-Pesa — a genuinely second payment lands past the double-tap
        # window.
        with patch("bnb.views._RESUBMIT_WINDOW", timedelta(seconds=0)):
            r = self.pay(b, amount="10000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["commission_paid"], "1000.00")
        self.assertEqual(
            Expense.objects.filter(referral=ref).aggregate(s=Sum("amount"))["s"],
            Decimal("1500.00"),
        )
        ref.refresh_from_db()
        self.assertEqual(ref.outstanding_commission, 0)

    def test_advance_covers_every_day_upfront(self):
        """A guest who pays every billed day's rate in advance — days they
        haven't slept yet — matures the voucher's whole value at once: the
        referrer receives the amount for all the days paid in full."""
        b = self.book(
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_payout_status="not_paid",
        )
        ref = Referral.objects.get(booking=b)
        # Three nights at 5000 paid upfront — all 3 days' 500 matured now.
        self.assertEqual(ref.days_matured, 3)
        self.assertEqual(ref.matured_commission, Decimal("1500.00"))
        self.assertEqual(ref.maturity, Referral.Maturity.MATURED)
        expense = Expense.objects.get(referral=ref)
        self.assertEqual(expense.amount, Decimal("1500.00"))

    def test_part_paid_day_earns_nothing(self):
        """A payment that doesn't cover a full day's rate matures no day —
        the referrer earns only on days paid in full."""
        b = self.book(
            payments=[{"guest": 0, "amount": "2500", "method": "cash"}],
            referrer_payout_status="not_paid",
        )
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.days_matured, 0)
        self.assertEqual(ref.matured_commission, Decimal("0.00"))
        self.assertFalse(Expense.objects.filter(referral=ref).exists())

    def test_not_paid_still_settles_what_was_collected(self):
        """'not_paid' leaves the voucher to auto-pay — a payment covering the
        room bill in full settles it on the spot."""
        b = self.book(
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_payout_status="not_paid", referrer_payout_method="mpesa",
        )
        expense = Expense.objects.get(referral__booking=b)
        # The settled bill pays the whole voucher out via M-Pesa.
        self.assertEqual(expense.amount, Decimal("1500.00"))
        self.assertEqual(expense.method, "mpesa")

    def test_partial_payout(self):
        """'partial' pays a named slice of the matured voucher — the rest
        stays owed and pays out on the next payment."""
        b = self.book(
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_payout_status="partial", referrer_payout_amount="200",
        )
        ref = Referral.objects.get(booking=b)
        expense = Expense.objects.get(referral=ref)
        self.assertEqual(expense.amount, Decimal("200.00"))

        r = self.pay(b, amount="1000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        # The 1300 still owed pays out on the next money movement.
        self.assertEqual(Expense.objects.filter(referral=ref).aggregate(s=Sum("amount"))["s"], Decimal("1500.00"))

    def test_partial_over_matured_rejected(self):
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Referred Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": (timezone.now() - timedelta(hours=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=2)).isoformat(),
            "referrer_name": "JANE MWANGI",
            "payments": [{"guest": 0, "amount": "5000", "method": "cash"}],
            "referrer_payout_status": "partial", "referrer_payout_amount": "9999",
        }, format="json")
        self.assertEqual(r.status_code, 400, r.content)

    def test_paid_with_partial_payment_pays_the_covered_days(self):
        """'paid' hands over what the client's money matured — a part-payment
        covering one billed day in full pays that day's share of the voucher,
        the rest staying owed until the client covers it."""
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Referred Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": (timezone.now() - timedelta(hours=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=2)).isoformat(),
            "referrer_name": "JANE MWANGI",
            "payments": [{"guest": 0, "amount": "5000", "method": "cash"}],
            "referrer_payout_status": "paid",
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        ref = Referral.objects.get(booking__pk=r.json()["id"])
        expense = Expense.objects.get(referral=ref)
        self.assertEqual(expense.amount, Decimal("500.00"))
        self.assertEqual(ref.days_matured, 1)
        self.assertEqual(ref.maturity, Referral.Maturity.PARTIAL)

    def test_payout_comes_off_the_till_expected(self):
        """A paid payout left the drawer — the till's expected balance and its
        spend ledger both reflect it, so the close doesn't report a shortage."""
        self.book(
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_payout_status="paid",
        )
        r = self.client.get("/api/bnb/tills/")
        self.assertEqual(r.status_code, 200, r.content)
        till = r.json()["results"][0] if "results" in r.json() else r.json()[0]
        # 15 000 cash in − 1 500 commission paid out of the drawer.
        self.assertEqual(till["cash_in"], "15000.00")
        self.assertEqual(till["expenses_cash"], "1500.00")
        self.assertEqual(till["expenses_total"], "1500.00")
        self.assertEqual(till["expected"], "13500.00")
        self.assertEqual(len(till["spend"]), 1)
        self.assertEqual(till["spend"][0]["kind"], "Referral commission")

    def test_paid_without_client_payment_rejected(self):
        """Nothing collected → nothing matured — 'paid' can't hand money over."""
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Referred Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": (timezone.now() - timedelta(hours=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=2)).isoformat(),
            "referrer_name": "JANE MWANGI",
            "payments": [{"guest": 0, "amount": "0", "method": "later"}],
            "referrer_payout_status": "paid",
        }, format="json")
        self.assertEqual(r.status_code, 400, r.content)

    def test_package_payment_earns_no_commission(self):
        """A package sale collected on the stay isn't a room payment — the
        commission waits on the room's money."""
        b = self.book(referrer_payout_status="not_paid")
        pkg = make_package(self.branch, amount="2500")
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/add-package/", {
            "package": pkg.pk, "method": "cash",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.matured_commission, Decimal("0.00"))
        self.assertFalse(Expense.objects.filter(referral=ref).exists())

        # Paying the room bill matures it — the package sale never counted.
        r = self.pay(b, amount="15000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["commission_paid"], "1500.00")
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.maturity, Referral.Maturity.MATURED)

    def test_post_checkout_settlement_releases_the_voucher(self):
        """The guest leaves owing — the voucher stays unmatured until the
        credit balance is settled; clearing it after checkout releases the
        whole commission."""
        b = self.book(
            payments=[{"guest": 0, "amount": "2500", "method": "cash"}],
            referrer_payout_status="not_paid",
        )
        ref = Referral.objects.get(booking=b)
        # Part of the repriced bill still owing — nothing matured.
        self.assertFalse(Expense.objects.filter(referral=ref).exists())

        r = self.client.post(f"/api/bnb/bookings/{b.pk}/checkout/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.CREDIT)

        # Settling the balance after checkout matures the voucher — the stay
        # repriced to the one night slept, so it pays its 500 in full.
        r = self.pay(b, amount="12500", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["commission_paid"], "500.00")
        self.assertEqual(r.json()["booking"]["status"], "completed")
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.matured_commission, Decimal("500.00"))
        self.assertEqual(Expense.objects.get(referral=ref).amount, Decimal("500.00"))

    def test_early_checkout_claws_back_overpaid(self):
        """The guest leaves before the booked span — the repriced bill prices
        a smaller voucher than the booked nights paid out, so the payout
        shrinks to what the settled bill still earns."""
        b = self.book(
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_payout_status="paid",
        )
        ref = Referral.objects.get(booking=b)
        expense = Expense.objects.get(referral=ref)
        self.assertEqual(expense.amount, Decimal("1500.00"))

        r = self.client.post(f"/api/bnb/bookings/{b.pk}/checkout/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        expense.refresh_from_db()
        # One night slept earns 500 — the other two nights' 1000 claws back.
        self.assertEqual(expense.amount, Decimal("500.00"))

    def test_agreed_amount_matures_per_paid_day(self):
        """An agreed commission is the per-day rate — each day the client
        covers in full earns that amount, so the voucher totals
        agreed × billed days."""
        b = self.book(
            payments=[{"guest": 0, "amount": "5000", "method": "cash"}],
            referrer_commission="3000", referrer_payout_status="not_paid",
        )
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.full_commission, Decimal("9000"))
        # One of three billed days paid in full — that day's agreed rate
        # matured and paid out.
        expense = Expense.objects.get(referral=ref)
        self.assertEqual(expense.amount, Decimal("3000.00"))
        self.assertEqual(ref.maturity, Referral.Maturity.PARTIAL)

        r = self.pay(b, amount="10000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        # The other two days earn the agreed rate each — the voucher matures.
        self.assertEqual(r.json()["applied"]["commission_paid"], "6000.00")
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.maturity, Referral.Maturity.MATURED)

    def test_agreed_amount_on_reservation_matures_at_checkin(self):
        """The agreed per-day rate prices a reservation's voucher the same
        way — it matures agreed × billed days once the prepaid client is
        checked in."""
        b = self.book(
            kind="reservation",
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_commission="500",
        )
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.full_commission, Decimal("1500"))
        self.assertEqual(ref.matured_commission, Decimal("0.00"))

        r = self.client.post(f"/api/bnb/bookings/{b.pk}/checkin/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["commission_paid"], "1500.00")

    def test_agreed_amount_on_day_rest_is_the_flat_rate(self):
        """A day rest bills one flat day — the agreed per-day commission is
        the voucher's whole value once the flat charge is covered."""
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Referred Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "day_rest",
            "start": (timezone.now() - timedelta(hours=2)).isoformat(),
            "end": (timezone.now() + timedelta(hours=4)).isoformat(),
            "referrer_name": "JANE MWANGI",
            "payments": [{"guest": 0, "amount": "5000", "method": "cash"}],
            "referrer_commission": "500", "referrer_payout_status": "not_paid",
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        ref = Referral.objects.get(booking__pk=r.json()["id"])
        self.assertEqual(ref.full_commission, Decimal("500"))
        self.assertEqual(Expense.objects.get(referral=ref).amount, Decimal("500.00"))

    def test_reservation_earns_once_checked_in(self):
        """A reservation's voucher earns nothing before the guest is in
        house — the prepayment matures it the moment they check in."""
        b = self.book(
            kind="reservation",
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
        )
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.matured_commission, Decimal("0.00"))
        self.assertFalse(Expense.objects.filter(referral=ref).exists())

        r = self.client.post(f"/api/bnb/bookings/{b.pk}/checkin/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        # The prepaid room bill matures the whole voucher at check-in.
        self.assertEqual(r.json()["applied"]["commission_paid"], "1500.00")
        expense = Expense.objects.get(referral=ref)
        self.assertEqual(expense.amount, Decimal("1500.00"))

    def test_reserved_voucher_cant_pay_out_yet(self):
        """A payout pick on a reservation is refused — the voucher only earns
        once the client is in house."""
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Referred Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "reservation",
            "start": (timezone.now() + timedelta(days=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=3)).isoformat(),
            "referrer_name": "JANE MWANGI",
            "payments": [{"guest": 0, "amount": "15000", "method": "cash"}],
            "referrer_payout_status": "paid",
        }, format="json")
        self.assertEqual(r.status_code, 400, r.content)

    def test_edit_added_referral_auto_pays_too(self):
        """A referrer added through Edit stay auto-pays like one named at
        check-in — the next room payment settles what it matured."""
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Referred Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": (timezone.now() - timedelta(hours=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=2)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        b = Booking.objects.get(pk=r.json()["id"])

        r = self.client.patch(f"/api/bnb/bookings/{b.pk}/", {
            "referrer_name": "JANE MWANGI", "referrer_phone": "0722000000",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        ref = Referral.objects.get(booking=b)
        self.assertTrue(ref.auto_payout)

        # A payment covering one billed day in full matures that day's share.
        r = self.pay(b, amount="5000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["commission_paid"], "500.00")
        self.assertEqual(Expense.objects.get(referral=ref).amount, Decimal("500.00"))

        # Covering the remaining days settles the rest through their channel.
        with patch("bnb.views._RESUBMIT_WINDOW", timedelta(seconds=0)):
            r = self.pay(b, amount="10000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["commission_paid"], "1000.00")
        self.assertEqual(
            Expense.objects.filter(referral=ref).aggregate(s=Sum("amount"))["s"],
            Decimal("1500.00"),
        )

    def test_edit_payment_resettles_the_commission(self):
        """Correcting a payment's amount re-cross-checks the covered days — a
        cut under the bill claws the uncovered days' payout back, a raise
        covering them again pays the voucher out."""
        b = self.book(
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_payout_status="paid",
        )
        ref = Referral.objects.get(booking=b)
        self.assertEqual(Expense.objects.get(referral=ref).amount, Decimal("1500.00"))
        pay = b.payments.get()

        r = self.client.post(f"/api/bnb/bookings/{b.pk}/edit-payment/", {
            "payment": pay.pk, "amount": "5000", "reason": "Money was short-counted",
            "staff_code": "600600",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        # 5000 covers one billed day in full — the other two days' 1000 claws back.
        self.assertEqual(r.json()["applied"]["commission_reverted"], "1000.00")
        self.assertEqual(Expense.objects.get(referral=ref).amount, Decimal("500.00"))

        r = self.client.post(f"/api/bnb/bookings/{b.pk}/edit-payment/", {
            "payment": pay.pk, "amount": "15000", "reason": "Recounted again",
            "staff_code": "600600",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["commission_paid"], "1000.00")
        self.assertEqual(
            Expense.objects.filter(referral=ref).aggregate(s=Sum("amount"))["s"],
            Decimal("1500.00"),
        )

    def test_proceed_pays_every_night_the_advance_covers(self):
        """The stay proceeds on the client's held advance — the advance still
        covers the repriced bill in full, so the bigger voucher settles the
        rest owed in one go."""
        # A one-night stay whose checkout already passed — the 15000 prepay
        # holds the next two nights in advance.
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Referred Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": (timezone.now() - timedelta(hours=60)).isoformat(),
            "end": (timezone.now() - timedelta(hours=36)).isoformat(),
            "referrer_name": "JANE MWANGI",
            "payments": [{"guest": 0, "amount": "15000", "method": "cash"}],
            "referrer_payout_status": "paid",
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        b = Booking.objects.get(pk=r.json()["id"])
        ref = Referral.objects.get(booking=b)
        # Only the one billed night earned — its day's commission paid out.
        self.assertEqual(Expense.objects.get(referral=ref).amount, Decimal("500.00"))

        r = self.client.post(f"/api/bnb/bookings/{b.pk}/proceed/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        # The two nights the advance covered matured at once — 500 × 2 pays out.
        self.assertEqual(r.json()["applied"]["commission_paid"], "1000.00")
        expense = Expense.objects.filter(referral=ref).latest("created_at")
        self.assertEqual(expense.amount, Decimal("1000.00"))
        ref.refresh_from_db()
        self.assertEqual(ref.outstanding_commission, 0)

    def test_stay_extension_settles_the_new_nights(self):
        """Pushing checkout out through Edit stay reprices the voucher — the
        money the client already paid still covers the bigger bill, so the
        newly owed commission settles on the save."""
        # The 25000 prepay covers two nights past the booked span in advance.
        b = self.book(
            payments=[{"guest": 0, "amount": "25000", "method": "cash"}],
            referrer_payout_status="paid",
        )
        ref = Referral.objects.get(booking=b)
        paid_so_far = Expense.objects.filter(referral=ref).aggregate(s=Sum("amount"))["s"]

        r = self.client.patch(f"/api/bnb/bookings/{b.pk}/", {
            "end": (b.end + timedelta(days=2)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        ref.refresh_from_db()
        self.assertEqual(ref.outstanding_commission, 0)
        self.assertEqual(
            Expense.objects.filter(referral=ref).aggregate(s=Sum("amount"))["s"],
            paid_so_far + Decimal("1000.00"),
        )

    def test_till_open_sweeps_owed_commission(self):
        """Commission matured while the drawer was shut has no till to pay out
        of — opening one settles every live stay's outstanding voucher."""
        b = self.book(referrer_payout_status="not_paid")
        ref = Referral.objects.get(booking=b)
        # Money filed into a named session lands even with the drawer shut —
        # the voucher matures on it but auto-pay finds no open till.
        past = TillSession.objects.get(branch=self.branch)
        TillSession.objects.filter(pk=past.pk).update(closed_at=timezone.now())
        r = self.pay(b, amount="15000", method="mpesa", till=past.pk)
        self.assertEqual(r.status_code, 200, r.content)
        ref.refresh_from_db()
        self.assertEqual(ref.outstanding_commission, Decimal("1500.00"))

        r = self.client.post("/api/bnb/tills/open/", {
            "opening_float": "0", "opening_mpesa": "0", "opening_card": "0",
            "staff_code": self.recep.code,
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        expense = Expense.objects.get(referral=ref)
        self.assertEqual(expense.amount, Decimal("1500.00"))
        ref.refresh_from_db()
        self.assertEqual(ref.outstanding_commission, Decimal("0.00"))

    def test_redeemed_credit_matures_the_voucher(self):
        """House credit settling the room bill releases the commission like
        any other payment — it covers the days the first payment left
        unpaid, maturing the rest of the voucher."""
        b = self.book(
            payments=[{"guest": 0, "amount": "5000", "method": "cash"}],
            referrer_payout_status="not_paid",
        )
        ref = Referral.objects.get(booking=b)
        # One billed day covered in full at check-in — its share paid out.
        self.assertEqual(Expense.objects.get(referral=ref).amount, Decimal("500.00"))
        Voucher.objects.create(
            branch=self.branch, booking=b, kind=Voucher.Kind.CREDIT,
            key=b.client_key, amount="10000",
            guest_name=b.guest_name, guest_phone=b.guest_phone,
        )
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/redeem-credit/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["commission_paid"], "1000.00")
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.maturity, Referral.Maturity.MATURED)

    def test_paid_choice_settles_only_whats_owed(self):
        """'paid' hands over what's still owed — not the matured total again —
        so a voucher already part-paid never double-pays its referrer."""
        b = self.book(
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_payout_status="partial", referrer_payout_amount="200",
        )
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.paid_out, Decimal("200.00"))

        r = self.client.patch(f"/api/bnb/bookings/{b.pk}/", {
            "referrer_payout_status": "paid",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        # 200 already handed over + the 1300 still owed — not another 1500.
        self.assertEqual(
            Expense.objects.filter(referral=ref).aggregate(s=Sum("amount"))["s"],
            Decimal("1500.00"),
        )
        ref.refresh_from_db()
        self.assertEqual(ref.outstanding_commission, 0)

    def test_partial_cant_pass_whats_still_owed(self):
        """A partial payout caps at the outstanding commission — commission
        already paid out isn't payable a second time."""
        b = self.book(
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_payout_status="partial", referrer_payout_amount="1400",
        )
        r = self.client.patch(f"/api/bnb/bookings/{b.pk}/", {
            "referrer_payout_status": "partial", "referrer_payout_amount": "500",
        }, format="json")
        # 1400 of the 1500 is already out — only 100 is still payable.
        self.assertEqual(r.status_code, 400, r.content)

    def test_commission_rerate_resettles_the_voucher(self):
        """Editing the agreed per-day commission re-cross-checks the voucher
        like a booking save — a raise pays the newly owed share out through
        the open till, a cut claws the overpaid payout back."""
        b = self.book(
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_payout_status="paid",
        )
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.paid_out, Decimal("1500.00"))

        # 800/day over the three billed days — the 900 difference pays out
        # on the edit instead of waiting on another payment.
        r = self.client.patch(f"/api/bnb/referrals/{ref.pk}/", {
            "commission_override": "800",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["paid_out"], "2400.00")
        ref.refresh_from_db()
        self.assertEqual(ref.matured_commission, Decimal("2400.00"))
        self.assertEqual(ref.outstanding_commission, 0)

        # Cutting the rate claws the now-overpaid share off the payout.
        r = self.client.patch(f"/api/bnb/referrals/{ref.pk}/", {
            "commission_override": "300",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["paid_out"], "900.00")
        ref.refresh_from_db()
        self.assertEqual(ref.paid_out, Decimal("900.00"))
        self.assertEqual(ref.outstanding_commission, 0)

    def test_referral_edit_pays_outstanding_commission(self):
        """A voucher that matured with no payout — commission earned while
        the drawer was shut — settles on the next referral edit too."""
        b = self.book(
            payments=[{"guest": 0, "amount": "15000", "method": "cash"}],
            referrer_payout_status="not_paid",
        )
        ref = Referral.objects.get(booking=b)
        Expense.objects.filter(referral=ref).delete()
        self.assertEqual(ref.outstanding_commission, Decimal("1500.00"))

        r = self.client.patch(f"/api/bnb/referrals/{ref.pk}/", {
            "referrer_phone": "0722000000",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["paid_out"], "1500.00")
