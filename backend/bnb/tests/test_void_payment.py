from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Booking, BookingPayment, BookingPaymentCorrection, TillSession

from .test_change_room import make, make_branch, make_room


class VoidPaymentTests(APITestCase):
    """Nulling a recorded payment — the branch manager's undo for money that
    should never have been taken. The row stops counting as money: nights it
    stretched the stay by pull back off the checkout, and a checked-out
    balance it settled re-opens (the stay goes back out on credit)."""

    def setUp(self):
        self.branch = make_branch("East House", "222222")
        self.recep = make("500500", branch=self.branch, first="Pam")
        self.manager = make(
            "600600", branch=self.branch, first="Mia",
            role=User.Role.BRANCH_MANAGER,
        )
        self.room = make_room(self.branch, "Suite 1", "5000")
        self.till = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)

    def book(self, start_offset_h=-1, end_offset_d=3, room=None, kind="stay"):
        r = self.client.post("/api/bnb/bookings/", {
            "room": (room or self.room).id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": kind,
            "start": (timezone.now() + timedelta(hours=start_offset_h)).isoformat(),
            "end": (timezone.now() + timedelta(days=end_offset_d)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def pay(self, booking, **data):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/pay/", data, format="json")

    def void(self, booking, payment, **data):
        return self.client.post(
            f"/api/bnb/bookings/{booking.pk}/void-payment/",
            {"payment": payment.pk, **data}, format="json",
        )

    def paid(self, booking):
        return Decimal(self.client.get(f"/api/bnb/bookings/{booking.pk}/").json()["paid"])

    def test_void_drops_the_money(self):
        self.client.force_authenticate(self.recep)
        b = self.book()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(self.paid(b), Decimal("2000"))
        self.client.force_authenticate(self.manager)
        r = self.void(b, pay, reason="Money never arrived")
        self.assertEqual(r.status_code, 200, r.content)
        pay.refresh_from_db()
        self.assertIsNotNone(pay.voided_at)
        self.assertEqual((pay.voided_by, pay.void_reason), (self.manager, "Money never arrived"))
        self.assertEqual(self.paid(b), Decimal("0"))
        cor = BookingPaymentCorrection.objects.get(payment=pay)
        self.assertEqual(cor.changes["voided"], ["live", "voided"])
        self.assertEqual(cor.reason, "Money never arrived")

    def test_receptionist_cannot_void(self):
        self.client.force_authenticate(self.recep)
        b = self.book()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        r = self.void(b, pay, reason="Trying")
        self.assertEqual(r.status_code, 403)
        pay.refresh_from_db()
        self.assertIsNone(pay.voided_at)

    def test_extension_nights_pull_back(self):
        """A payment that bought nights gives them back when nulled."""
        self.client.force_authenticate(self.recep)
        b = self.book()
        end = b.end
        self.pay(b, amount="10000", method="cash", extend_nights=2)
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=2))
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.extended_nights, 2)
        self.client.force_authenticate(self.manager)
        r = self.void(b, pay, reason="Recorded twice")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["nights_deducted"], 2)
        b.refresh_from_db()
        self.assertEqual(b.end, end)
        pay.refresh_from_db()
        self.assertEqual(pay.extended_nights, 0)

    def test_split_extension_voids_on_first_leg(self):
        """The extension rides the split's first leg — nulling a later leg
        drops only its money, nulling the first pulls the nights too."""
        self.client.force_authenticate(self.recep)
        b = self.book()
        end = b.end
        self.pay(b, extend_nights=2, payments=[
            {"amount": "6000", "method": "mpesa", "reference": "MPX2"},
            {"amount": "4000", "method": "cash"},
        ])
        legs = list(BookingPayment.objects.filter(booking=b).order_by("pk"))
        self.assertEqual((legs[0].extended_nights, legs[1].extended_nights), (2, 0))
        self.client.force_authenticate(self.manager)
        # Null the money-only leg first — the stay keeps its bought nights.
        r = self.void(b, legs[1], reason="Leg recorded in error")
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=2))
        # Null the extension leg — the nights pull back.
        r = self.void(b, legs[0], reason="Payment reversed")
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.end, end)
        self.assertEqual(self.paid(b), Decimal("0"))

    def test_settled_credit_reopens(self):
        """A payment that settled a checked-out balance flips the stay back
        to credit when nulled — the client's portal reads as it did before."""
        self.client.force_authenticate(self.recep)
        b = self.book()
        out = self.client.post(f"/api/bnb/bookings/{b.pk}/checkout/", {}, format="json")
        self.assertEqual(out.json()["status"], "credit")
        r = self.pay(b, amount=out.json()["balance"], method="cash")
        self.assertEqual(r.json()["booking"]["status"], "completed")
        pay = BookingPayment.objects.get(booking=b)
        self.client.force_authenticate(self.manager)
        r = self.void(b, pay, reason="Settlement bounced")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["booking"]["status"], "credit")
        self.assertEqual(r.json()["applied"]["status"], "credit")

    def test_guards(self):
        self.client.force_authenticate(self.recep)
        b = self.book()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        self.client.force_authenticate(self.manager)
        # Reason is required.
        self.assertEqual(self.void(b, pay).status_code, 400)
        self.assertEqual(self.void(b, pay, reason="  ").status_code, 400)
        r = self.void(b, pay, reason="Bad record")
        self.assertEqual(r.status_code, 200, r.content)
        # Already nulled.
        self.assertEqual(self.void(b, pay, reason="Again").status_code, 400)
        # A nulled row can't be corrected either.
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/edit-payment/", {
            "payment": pay.pk, "amount": "1500", "reason": "Fix",
        }, format="json")
        self.assertEqual(r.status_code, 400)

    def test_voucher_rows_cant_void(self):
        self.client.force_authenticate(self.manager)
        b = self.book()
        pay = BookingPayment.objects.create(
            booking=b, amount="500", method="voucher", reference="Advance credit VC-0001",
        )
        r = self.void(b, pay, reason="Try")
        self.assertEqual(r.status_code, 400)
        pay.refresh_from_db()
        self.assertIsNone(pay.voided_at)

    def test_till_totals_skip_voided(self):
        """A nulled payment leaves the till session's channel totals."""
        self.client.force_authenticate(self.recep)
        b = self.book()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        till = self.client.get("/api/bnb/tills/?open=1").json()[0]
        self.assertEqual(Decimal(till["cash_in"]), Decimal("2000"))
        self.client.force_authenticate(self.manager)
        self.assertEqual(self.void(b, pay, reason="Never received").status_code, 200)
        till = self.client.get("/api/bnb/tills/?open=1").json()[0]
        self.assertEqual(Decimal(till["cash_in"]), Decimal("0"))
