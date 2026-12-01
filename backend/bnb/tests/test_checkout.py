from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from bnb.models import Booking, BookingPayment, TillSession

from .test_change_room import make, make_branch, make_room


class CheckoutTests(APITestCase):
    """Checkout settles the advance held — the bill accrues per night slept,
    so money paid ahead refunds or stays with the house by `settle`."""

    def setUp(self):
        self.branch = make_branch("South House", "333333")
        self.recep = make("600600", branch=self.branch, first="Cleo")
        self.room = make_room(self.branch, "Suite 9", "5000")
        # Money in or out needs an open till — the front desk opens one first.
        self.till = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        self.client.force_authenticate(self.recep)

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

    def checkout(self, booking, **data):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/checkout/", data, format="json")

    def get(self, booking):
        return self.client.get(f"/api/bnb/bookings/{booking.pk}/").json()

    def test_advance_held_accrues(self):
        """Paid for the whole stay, one night in — the rest sits as held
        advance and matures into payment as each night passes."""
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        j = self.get(b)
        # Started an hour ago — one of the four booked nights has been earned.
        self.assertEqual(Decimal(j["earned"]), Decimal("5000"))
        self.assertEqual(Decimal(j["held"]), Decimal("15000"))
        self.assertEqual(Decimal(j["due"]), Decimal("0"))

    def test_due_counts_slept_nights_only(self):
        """A guest who paid nothing owes only the nights elapsed — the booked
        nights ahead aren't debt yet."""
        b = self.book()
        j = self.get(b)
        self.assertEqual(Decimal(j["earned"]), Decimal("5000"))
        self.assertEqual(Decimal(j["due"]), Decimal("5000"))
        self.assertEqual(Decimal(j["held"]), Decimal("0"))

    def test_early_checkout_refund(self):
        """Leaving after one of four nights — 'refund' hands the three held
        nights back and reprices the stay to the night slept."""
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        r = self.checkout(b, settle="refund", method="mpesa")
        self.assertEqual(r.status_code, 200, r.content)
        j = r.json()
        self.assertEqual(j["status"], "completed")
        self.assertEqual(Decimal(j["bill"]), Decimal("5000"))
        self.assertEqual(Decimal(j["paid"]), Decimal("5000"))
        self.assertEqual(Decimal(j["held"]), Decimal("0"))
        pay = BookingPayment.objects.get(booking=b, amount__lt=0)
        self.assertEqual((pay.amount, pay.method, pay.reference), (Decimal("-15000"), "mpesa", "Early checkout refund"))
        b.refresh_from_db()
        self.assertIsNotNone(b.actual_end)
        self.assertEqual(b.end, b.actual_end)

    def test_early_checkout_keep(self):
        """'keep' — the house keeps the advance; the stay bills its booked
        span and nothing moves through the till."""
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        end = b.end
        r = self.checkout(b, settle="keep")
        self.assertEqual(r.status_code, 200, r.content)
        j = r.json()
        self.assertEqual(j["status"], "completed")
        self.assertEqual(Decimal(j["bill"]), Decimal("20000"))
        self.assertEqual(Decimal(j["held"]), Decimal("0"))
        self.assertFalse(BookingPayment.objects.filter(booking=b, amount__lt=0).exists())
        b.refresh_from_db()
        self.assertEqual(b.end, end)
        self.assertIsNotNone(b.actual_end)

    def test_refund_needs_method(self):
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        r = self.checkout(b, settle="refund")
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)

    def test_refund_needs_open_till(self):
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        self.till.closed_at = timezone.now()
        self.till.save(update_fields=["closed_at"])
        r = self.checkout(b, settle="refund", method="cash")
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)

    def test_early_checkout_owing_goes_on_credit(self):
        """Leaving early having paid less than the nights slept — only the
        slept nights are owed; the unused booked nights aren't debt."""
        b = self.book(start_offset_h=-26, end_offset_d=2)
        self.assertEqual(self.pay(b, amount="5000", method="cash").status_code, 200)
        r = self.checkout(b)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["status"], "credit")
        b.refresh_from_db()
        # 26h in = 2 nights slept of a 4-night booking — the stay repriced to 2.
        self.assertEqual(Decimal(self.get(b)["bill"]), Decimal("10000"))
        self.assertEqual(Decimal(self.get(b)["balance"]), Decimal("5000"))

    def test_late_checkout_keeps_billing(self):
        """A stay that ran past checkout bills the overrun once it closes —
        `actual_end` freezes the late nights onto the bill."""
        b = self.book(start_offset_h=-26, end_offset_d=-1)  # booked span ended yesterday
        r = self.checkout(b)
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertIsNotNone(b.actual_end)
        j = self.get(b)
        # Booked 2 nights + ~1 late night at the listed price.
        self.assertGreaterEqual(Decimal(j["bill"]), Decimal("10000"))
        self.assertEqual(j["status"], "credit")

    def test_reserved_booking_cannot_check_out(self):
        """A reservation that never started isn't checked out — it's cancelled."""
        b = self.book(start_offset_h=24, end_offset_d=4, kind="reservation")
        r = self.checkout(b)
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.RESERVED)

    def proceed(self, booking):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/proceed/")

    def test_proceed_spends_advance(self):
        """Past checkout with money still held — 'proceed' stretches the stay
        to the next checkout boundary; the overrun reprices to the agreed
        rate and no money moves."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        now = timezone.now()
        Booking.objects.filter(pk=b.pk).update(
            start=now - timedelta(hours=50), end=now - timedelta(hours=2), rate=Decimal("4000"))
        b.refresh_from_db()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        end = b.end
        # 2 booked nights @4000 + 1 late night @5000 listed — held is 7000.
        j = self.get(b)
        self.assertEqual(Decimal(j["held"]), Decimal("7000"))
        r = self.proceed(b)
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=1))
        self.assertGreater(b.end, timezone.now())
        # The late night repriced to the agreed 4000 — held covers more now.
        j = self.get(b)
        self.assertEqual(Decimal(j["earned"]), Decimal("12000"))
        self.assertEqual(Decimal(j["held"]), Decimal("8000"))
        self.assertEqual(BookingPayment.objects.filter(booking=b).count(), 1)

    def test_proceed_covers_multiple_owed_nights(self):
        """Two nights past checkout — the advance stretches the stay over
        both of them and out to the next boundary."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        now = timezone.now()
        Booking.objects.filter(pk=b.pk).update(
            start=now - timedelta(hours=50), end=now - timedelta(hours=26), rate=Decimal("4000"))
        b.refresh_from_db()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        end = b.end
        r = self.proceed(b)
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=2))
        self.assertGreater(b.end, timezone.now())
        j = self.get(b)
        # 1 booked + 2 extended = 3 nights @4000 all paid from the advance.
        self.assertEqual(Decimal(j["earned"]), Decimal("12000"))
        self.assertEqual(Decimal(j["held"]), Decimal("8000"))

    def test_proceed_needs_advance(self):
        """No money held — the guest pays or leaves; proceeding doesn't
        stretch the stay."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        Booking.objects.filter(pk=b.pk).update(end=timezone.now() - timedelta(hours=2))
        b.refresh_from_db()
        end = b.end
        r = self.proceed(b)
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.end, end)

    def test_proceed_short_advance_stays_overdue(self):
        """The advance can't cover the overrun nights already slept —
        reaching the next boundary is out of reach, so the stay doesn't
        stretch."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        now = timezone.now()
        Booking.objects.filter(pk=b.pk).update(
            start=now - timedelta(hours=50), end=now - timedelta(hours=26), rate=Decimal("4000"))
        b.refresh_from_db()
        # 3 nights elapsed @4000 = 12000 repriced — 11000 doesn't reach it.
        self.assertEqual(self.pay(b, amount="11000", method="cash").status_code, 200)
        end = b.end
        r = self.proceed(b)
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.end, end)

    def test_proceed_blocked_by_next_booking(self):
        """The room is spoken for after checkout — staying on isn't possible."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        Booking.objects.filter(pk=b.pk).update(end=timezone.now() - timedelta(hours=2))
        b.refresh_from_db()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        self.book(start_offset_h=20, end_offset_d=3)
        r = self.proceed(b)
        self.assertEqual(r.status_code, 400)

    def test_proceed_only_for_occupied_stays(self):
        b = self.book(start_offset_h=24, end_offset_d=4, kind="reservation")
        r = self.proceed(b)
        self.assertEqual(r.status_code, 400)
