from datetime import timedelta
from decimal import Decimal

from django.db.models import Sum
from django.utils import timezone
from rest_framework.test import APITestCase

from bnb.models import Booking, Expense, Referral, TillSession

from .test_change_room import make, make_branch
from bnb.models import Room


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
        """'paid' hands over everything the client's payment matured — the whole
        voucher when the bill is settled in full."""
        b = self.book(
            payments=[{"guest": 0, "amount": "10000", "method": "cash"}],
            referrer_payout_status="paid",
        )
        ref = Referral.objects.get(booking=b)
        self.assertEqual(ref.payout_method, "cash")
        self.assertTrue(ref.auto_payout)
        expense = Expense.objects.get(referral=ref)
        # 500 commission × 2 nights — the full voucher.
        self.assertEqual(expense.amount, Decimal("1000.00"))
        self.assertEqual(expense.category, Expense.Category.COMMISSION)
        self.assertEqual(expense.method, "cash")
        self.assertEqual(ref.outstanding_commission, 0)

    def test_not_paid_then_auto_pays_later(self):
        """A guest who pays later leaves the commission unpaid — the later
        payment pays it out automatically through the referral's channel."""
        b = self.book(
            payments=[{"guest": 0, "amount": "0", "method": "later"}],
            referrer_payout_status="not_paid", referrer_payout_method="mpesa",
        )
        ref = Referral.objects.get(booking=b)
        self.assertFalse(Expense.objects.filter(referral=ref).exists())

        r = self.pay(b, amount="5000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["commission_paid"], "500.00")
        expense = Expense.objects.get(referral=ref)
        # One of two nights paid → half the voucher pays out, via M-Pesa.
        self.assertEqual(expense.amount, Decimal("500.00"))
        self.assertEqual(expense.method, "mpesa")

        # The rest pays out as the client settles.
        r = self.pay(b, amount="5000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(Expense.objects.filter(referral=ref).count(), 2)
        ref.refresh_from_db()
        self.assertEqual(ref.outstanding_commission, 0)

    def test_partial_payout(self):
        """'partial' pays a named amount now — the rest auto-pays later."""
        b = self.book(
            payments=[{"guest": 0, "amount": "5000", "method": "cash"}],
            referrer_payout_status="partial", referrer_payout_amount="200",
        )
        ref = Referral.objects.get(booking=b)
        expense = Expense.objects.get(referral=ref)
        self.assertEqual(expense.amount, Decimal("200.00"))

        r = self.pay(b, amount="5000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(Expense.objects.filter(referral=ref).aggregate(s=Sum("amount"))["s"], Decimal("1000.00"))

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

    def test_payout_comes_off_the_till_expected(self):
        """A paid payout left the drawer — the till's expected balance and its
        spend ledger both reflect it, so the close doesn't report a shortage."""
        self.book(
            payments=[{"guest": 0, "amount": "10000", "method": "cash"}],
            referrer_payout_status="paid",
        )
        r = self.client.get("/api/bnb/tills/")
        self.assertEqual(r.status_code, 200, r.content)
        till = r.json()["results"][0] if "results" in r.json() else r.json()[0]
        # 10 000 cash in − 1 000 commission paid out of the drawer.
        self.assertEqual(till["cash_in"], "10000.00")
        self.assertEqual(till["expenses_cash"], "1000.00")
        self.assertEqual(till["expenses_total"], "1000.00")
        self.assertEqual(till["expected"], "9000.00")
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
