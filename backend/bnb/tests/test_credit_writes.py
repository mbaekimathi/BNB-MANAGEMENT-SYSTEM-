from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from bnb.models import Booking, BookingPayment, TillSession, Voucher

from .test_change_room import make, make_branch, make_room


class CreditWriteTests(APITestCase):
    """House-credit rows aren't desk money — a 'voucher' or 'balance' payment
    can only come from the redeem-credit and pay flows, never typed into a
    booking's payments list by hand."""

    def setUp(self):
        self.branch = make_branch("North House", "444444")
        self.recep = make("700700", branch=self.branch, first="Nel")
        self.room = make_room(self.branch, "Suite 5", "5000")
        TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        self.client.force_authenticate(self.recep)

    def book(self, start_offset_h=-1, end_offset_d=3, kind="stay", **extra):
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": kind,
            "start": (timezone.now() + timedelta(hours=start_offset_h)).isoformat(),
            "end": (timezone.now() + timedelta(days=end_offset_d)).isoformat(),
            **extra,
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def pay(self, booking, **data):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/pay/", data, format="json")

    def test_voucher_row_rejected_on_create(self):
        """A 'voucher' payment typed into the registration's payments list is
        phantom money — no voucher stands behind it, so the write refuses."""
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": timezone.now().isoformat(),
            "end": (timezone.now() + timedelta(days=3)).isoformat(),
            "payments": [{"guest": 0, "amount": "5000", "method": "voucher"}],
        }, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertFalse(BookingPayment.objects.filter(method="voucher").exists())

    def test_voucher_row_rejected_on_update(self):
        """A payments-replacing edit can't smuggle a 'voucher' row in either."""
        b = self.book()
        r = self.client.patch(f"/api/bnb/bookings/{b.pk}/", {
            "payments": [{"guest": 0, "amount": "5000", "method": "voucher"}],
        }, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())

    def test_balance_row_rejected_on_update(self):
        """'balance' markers come from the pay action only."""
        b = self.book()
        r = self.client.patch(f"/api/bnb/bookings/{b.pk}/", {
            "payments": [{"guest": 0, "amount": "0", "method": "balance"}],
        }, format="json")
        self.assertEqual(r.status_code, 400)

    def test_payments_replace_keeps_credit_rows(self):
        """A payments-replacing edit rewrites the desk's rows but keeps the
        ones only the credit flows write — the 'voucher' payment and its
        redeemed vouchers stay consistent, and a 'balance' marker survives."""
        b = self.book(end_offset_d=2)                                 # bill 15000
        # An overpayment held on the booking, settled from balance once.
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        # Client credit from an earlier stay — redeemed onto this bill.
        Voucher.objects.create(
            branch=self.branch, booking=b, key="ph:254712345678",
            amount=Decimal("2000"), guest_name="Main Guest", guest_phone="0712345678",
        )
        self.assertEqual(self.client.post(f"/api/bnb/bookings/{b.pk}/redeem-credit/").status_code, 200)
        self.assertEqual(self.pay(b, amount="0", method="balance").status_code, 200)
        # The edit sends a fresh payments list — house rows must survive it.
        r = self.client.patch(f"/api/bnb/bookings/{b.pk}/", {
            "payments": [{"guest": 0, "amount": "500", "method": "cash", "reference": "NEW1"}],
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        methods = sorted(p.method for p in BookingPayment.objects.filter(booking=b))
        self.assertEqual(methods, ["balance", "cash", "voucher"])

    def test_redeem_credit_on_reservation(self):
        """Credit lands on a reservation too — the voucher payment files as
        its prepayment, settling the bill ahead of arrival."""
        b = self.book(start_offset_h=24, end_offset_d=4, kind="reservation")
        Voucher.objects.create(
            branch=self.branch, booking=b, key="ph:254712345678",
            amount=Decimal("3000"), guest_name="Main Guest", guest_phone="0712345678",
        )
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/redeem-credit/")
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b, method="voucher")
        self.assertTrue(pay.prepayment)

    def test_redeem_credit_capped(self):
        """`amount` caps the spend — a voucher straddling the cap splits, so
        exactly the typed figure lands and the rest stays outstanding."""
        b = self.book(end_offset_d=2)                                 # bill 15000
        v = Voucher.objects.create(
            branch=self.branch, booking=b, key="ph:254712345678",
            amount=Decimal("3000"), guest_name="Main Guest", guest_phone="0712345678",
        )
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/redeem-credit/", {"amount": "2000"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(Decimal(r.json()["applied"]["amount"]), Decimal("2000"))
        # The voucher shrank to the capped spend; the leftover stands as a
        # fresh voucher still outstanding on the client's account.
        v.refresh_from_db()
        self.assertEqual((v.amount, v.redeemed_at is not None), (Decimal("2000"), True))
        left = Voucher.objects.get(key="ph:254712345678", redeemed_at__isnull=True)
        self.assertEqual(left.amount, Decimal("1000"))
        pay = BookingPayment.objects.get(booking=b, method="voucher")
        self.assertEqual(pay.amount, Decimal("2000"))
        # Only the capped slice settled — the rest of the bill stays due.
        self.assertEqual(Decimal(r.json()["booking"]["balance"]), Decimal("13000"))

    def test_redeem_credit_cap_guards(self):
        """A cap must be a positive amount."""
        b = self.book()
        Voucher.objects.create(
            branch=self.branch, booking=b, key="ph:254712345678",
            amount=Decimal("3000"), guest_name="Main Guest", guest_phone="0712345678",
        )
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/redeem-credit/", {"amount": "0"}, format="json")
        self.assertEqual(r.status_code, 400)
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/redeem-credit/", {"amount": "bogus"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())
