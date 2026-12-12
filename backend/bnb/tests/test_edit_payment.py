from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from bnb.models import Booking, BookingPayment, BookingPaymentCorrection, TillSession

from .test_change_room import make, make_branch, make_room


class EditPaymentTests(APITestCase):
    """Correcting a recorded payment — amount, channel, reference or time paid.
    Every edit demands a reason and writes a correction row, so the money
    ledger never changes without a note."""

    def setUp(self):
        self.branch = make_branch("East House", "222222")
        self.recep = make("500500", branch=self.branch, first="Pam")
        self.room = make_room(self.branch, "Suite 1", "5000")
        self.other_room = make_room(self.branch, "Suite 2", "4000")
        self.till = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        self.client.force_authenticate(self.recep)

    def booking(self, room=None):
        r = self.client.post("/api/bnb/bookings/", {
            "room": (room or self.room).id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": (timezone.now() - timedelta(hours=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=3)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def pay(self, booking, **data):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/pay/", data, format="json")

    def edit(self, booking, payment, **data):
        return self.client.post(
            f"/api/bnb/bookings/{booking.pk}/edit-payment/",
            {"payment": payment.pk, "staff_code": "500500", **data}, format="json",
        )

    def test_staff_code_required(self):
        """Every correction asks for a staff code — the audit row must name
        the member who made it, not just the account signed in."""
        b = self.booking()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/edit-payment/", {
            "payment": pay.pk, "amount": "1500", "reason": "No code sent",
        }, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("staff_code", r.json())
        r = self.edit(b, pay, amount="1500", reason="Code keyed", staff_code="999999")
        self.assertEqual(r.status_code, 400)
        self.assertIn("staff_code", r.json())
        pay.refresh_from_db()
        self.assertEqual(pay.amount, Decimal("2000"))

    def test_edit_amount_writes_correction(self):
        b = self.booking()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        r = self.edit(b, pay, amount="1500", reason="Wrong amount keyed in at the desk")
        self.assertEqual(r.status_code, 200, r.content)
        pay.refresh_from_db()
        self.assertEqual(pay.amount, Decimal("1500"))
        cor = BookingPaymentCorrection.objects.get(payment=pay)
        self.assertEqual(cor.changes["amount"], ["2000.00", "1500.00"])
        self.assertEqual(cor.reason, "Wrong amount keyed in at the desk")
        self.assertEqual(cor.corrected_by, self.recep)

    def test_reason_required(self):
        b = self.booking()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(self.edit(b, pay, amount="1500").status_code, 400)
        self.assertEqual(self.edit(b, pay, amount="1500", reason="  ").status_code, 400)
        pay.refresh_from_db()
        self.assertEqual(pay.amount, Decimal("2000"))
        self.assertFalse(BookingPaymentCorrection.objects.exists())

    def test_method_reference_and_time(self):
        b = self.booking()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        when = timezone.now() - timedelta(hours=2)
        r = self.edit(b, pay, method="mpesa", reference="QBX7TEST01", paid_at=when.isoformat(),
                     reason="Paid by M-Pesa, not cash")
        self.assertEqual(r.status_code, 200, r.content)
        pay.refresh_from_db()
        self.assertEqual((pay.method, pay.reference), ("mpesa", "QBX7TEST01"))
        changes = BookingPaymentCorrection.objects.get(payment=pay).changes
        self.assertIn("method", changes)
        self.assertIn("paid_at", changes)

    def test_nothing_changed(self):
        b = self.booking()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        r = self.edit(b, pay, amount="2000", reason="Same value")
        self.assertEqual(r.status_code, 400)
        self.assertFalse(BookingPaymentCorrection.objects.exists())

    def test_markers_and_credit_cant_be_edited(self):
        b = self.booking()
        self.pay(b, amount="0", method="later")
        marker = BookingPayment.objects.get(booking=b)
        r = self.edit(b, marker, reference="x", reason="Fix")
        self.assertEqual(r.status_code, 400)

    def test_other_bookings_payment_rejected(self):
        b = self.booking()
        other = self.booking(room=self.other_room)
        self.pay(other, amount="500", method="cash")
        pay = BookingPayment.objects.get(booking=other)
        r = self.edit(b, pay, amount="600", reason="Wrong booking")
        self.assertEqual(r.status_code, 404)
        pay.refresh_from_db()
        self.assertEqual(pay.amount, Decimal("500"))
