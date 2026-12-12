from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch

from django.db.models import Sum
from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Booking, BookingPackage, BookingPayment, BookingPaymentCorrection, Expense, Referral, Room, TillSession

from .test_change_room import make, make_branch, make_room
from .test_add_package import make_package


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
            {"payment": payment.pk, "staff_code": "600600", **data}, format="json",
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
            "payment": pay.pk, "amount": "1500", "reason": "Fix", "staff_code": "600600",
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

    def test_package_sale_comes_off_the_bill(self):
        """The sale its payment collected was one desk action — nulling the
        money takes the package off the bill too."""
        self.client.force_authenticate(self.recep)
        b = self.book()
        pkg = make_package(self.branch)
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/add-package/", {
            "package": pkg.pk, "method": "cash",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.package, BookingPackage.objects.get(booking=b))
        bill = Decimal(r.json()["booking"]["bill"])
        self.client.force_authenticate(self.manager)
        r = self.void(b, pay, reason="Sale recorded twice")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["package_removed"], "Airport pickup")
        self.assertFalse(BookingPackage.objects.filter(booking=b).exists())
        self.assertEqual(Decimal(r.json()["booking"]["bill"]), bill - Decimal("2500"))
        cor = BookingPaymentCorrection.objects.get(payment=pay)
        self.assertEqual(cor.changes["package"], ["Airport pickup", None])

    def test_unpaid_package_stays_on_the_bill(self):
        """A payment unrelated to the sale voids alone — a package billed but
        not paid by it stays owed."""
        self.client.force_authenticate(self.recep)
        b = self.book()
        pkg = make_package(self.branch)
        self.client.post(f"/api/bnb/bookings/{b.pk}/add-package/", {"package": pkg.pk}, format="json")
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        self.client.force_authenticate(self.manager)
        r = self.void(b, pay, reason="Wrong amount")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertNotIn("package_removed", r.json()["applied"])
        self.assertTrue(BookingPackage.objects.filter(booking=b).exists())

    def referred(self, room):
        """A referred client on a stay — the room's commission prices the
        voucher at 500 × billed nights, maturing once the client settles the
        room bill in full."""
        b = self.book(end_offset_d=2, room=room)
        Referral.objects.create(
            branch=self.branch, booking=b, referrer_name="JANE MWANGI",
            referrer_phone="0722000000", auto_payout=True,
        )
        return b

    def test_referral_payout_claws_back(self):
        """Nulling a payment un-covers the days its money paid — the voucher
        drops to the days still covered in full and the difference claws
        back off the referrer's payouts."""
        self.client.force_authenticate(self.recep)
        room = Room.objects.create(branch=self.branch, name="Suite 9", room_type=Room.Type.TWIN, price="5000", commission="500")
        b = self.referred(room)
        # The first payment covers two billed days in full — their share of
        # the voucher pays out; the second covers the last day.
        self.pay(b, amount="10000", method="cash")
        self.assertEqual(
            Expense.objects.filter(referral__booking=b).aggregate(s=Sum("amount"))["s"],
            Decimal("1000.00"),
        )
        with patch("bnb.views._RESUBMIT_WINDOW", timedelta(seconds=0)):
            self.pay(b, amount="5000", method="cash")
        legs = list(BookingPayment.objects.filter(booking=b).order_by("pk"))
        self.assertEqual(
            Expense.objects.filter(referral__booking=b).aggregate(s=Sum("amount"))["s"],
            Decimal("1500.00"),
        )
        self.client.force_authenticate(self.manager)
        r = self.void(b, legs[1], reason="Payment reversed")
        self.assertEqual(r.status_code, 200, r.content)
        # Back to two covered days — the third day's payout claws back.
        self.assertEqual(r.json()["applied"]["commission_reverted"], "500.00")
        self.assertEqual(
            Expense.objects.filter(referral__booking=b).aggregate(s=Sum("amount"))["s"],
            Decimal("1000.00"),
        )
        ref = Referral.objects.get(booking=b)
        ref.booking = Booking.objects.get(pk=b.pk)
        self.assertEqual(ref.matured_commission, Decimal("1000.00"))
        self.assertEqual(ref.outstanding_commission, Decimal("0"))

    def test_referral_full_claw_drops_the_payout(self):
        """Nulling the only payment un-matures the whole voucher — the payout
        it earned disappears from the spend ledger."""
        self.client.force_authenticate(self.recep)
        room = Room.objects.create(branch=self.branch, name="Suite 8", room_type=Room.Type.TWIN, price="5000", commission="500")
        b = self.referred(room)
        self.pay(b, amount="15000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(Expense.objects.filter(referral__booking=b).count(), 1)
        self.client.force_authenticate(self.manager)
        r = self.void(b, pay, reason="Money never arrived")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["commission_reverted"], "1500.00")
        self.assertFalse(Expense.objects.filter(referral__booking=b).exists())
