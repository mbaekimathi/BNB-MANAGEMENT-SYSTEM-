from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from bnb.models import Booking, BookingPayment, TillSession, Voucher

from .test_change_room import make, make_branch, make_room


class RecheckinTests(APITestCase):
    """Undo a mistaken checkout — the guest returns in house on the stay's
    original span while the room is still free; once the room moves on to
    another client the re-check-in locks."""

    def setUp(self):
        self.branch = make_branch("North House", "777777")
        self.recep = make("800800", branch=self.branch, first="Neo")
        self.room = make_room(self.branch, "Room 33", "5000")
        self.till = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        self.client.force_authenticate(self.recep)

    def book(self, start_offset_h=-1, end_offset_d=3, room=None, kind="stay", name="Main Guest"):
        r = self.client.post("/api/bnb/bookings/", {
            "room": (room or self.room).id, "guest_name": name, "guest_phone": "0712345678",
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

    def recheckin(self, booking):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/recheckin/")

    def get(self, booking):
        return self.client.get(f"/api/bnb/bookings/{booking.pk}/").json()

    def test_recheckin_restores_the_stay(self):
        """An early checkout repriced the stay to the nights slept — the undo
        puts the booked span back and the guest is in house again."""
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        booked_end = b.end
        self.assertEqual(self.checkout(b, settle="keep").status_code, 200)
        b.refresh_from_db()
        self.assertEqual(b.end, b.actual_end)
        r = self.recheckin(b)
        self.assertEqual(r.status_code, 200, r.content)
        j = r.json()
        self.assertEqual(j["status"], "occupied")
        self.assertIsNone(j["actual_end"])
        b.refresh_from_db()
        self.assertEqual((b.status, b.end), (Booking.Status.OCCUPIED, booked_end))
        self.assertIsNone(b.pre_checkout_end)
        # The whole booked span bills again — the paid 20000 covers all four
        # nights, so the bill's back to 20000 with nothing held nor due.
        j = self.get(b)
        self.assertEqual(Decimal(j["bill"]), Decimal("20000"))
        self.assertEqual(Decimal(j["held"]), Decimal("0"))

    def test_recheckin_pulls_back_the_advance_voucher(self):
        """The 'advance' voucher the checkout issued never leaves the desk —
        it stood for money still on the booking, so it goes with the undo."""
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        self.assertEqual(self.checkout(b, settle="keep").status_code, 200)
        self.assertTrue(Voucher.objects.filter(booking=b, kind=Voucher.Kind.ADVANCE).exists())
        self.assertEqual(self.recheckin(b).status_code, 200)
        self.assertFalse(Voucher.objects.filter(booking=b).exists())
        # The client's rollup shows no parked credit either.
        r = self.client.get("/api/bnb/bookings/client-credit/?key=ph:254712345678")
        self.assertEqual(Decimal(r.json()["total"]), Decimal("0"))

    def test_recheckin_locked_once_the_room_is_occupied(self):
        """The room was handed to another guest — the last client can't be
        put back on top of them."""
        b = self.book()
        self.assertEqual(self.checkout(b).status_code, 200)
        other = self.book(name="Next Guest")
        r = self.recheckin(b)
        self.assertEqual(r.status_code, 400, r.content)
        b.refresh_from_db()
        # Nothing was paid — the refused undo leaves the stay out on credit.
        self.assertEqual(b.status, Booking.Status.CREDIT)
        other.refresh_from_db()
        self.assertEqual(other.status, Booking.Status.OCCUPIED)

    def test_recheckin_locked_by_a_reserved_overlap(self):
        """A reservation covering the restored checkout window locks the undo."""
        b = self.book(end_offset_d=4)
        self.assertEqual(self.checkout(b).status_code, 200)
        self.book(start_offset_h=48, end_offset_d=6, kind="reservation", name="Next Guest")
        r = self.recheckin(b)
        self.assertEqual(r.status_code, 400)

    def test_recheckin_allows_a_reservation_past_the_stay(self):
        """A booking that starts after the restored checkout doesn't lock —
        the returning guest is gone before it begins."""
        b = self.book(end_offset_d=2)
        self.assertEqual(self.checkout(b).status_code, 200)
        self.book(start_offset_h=4 * 24, end_offset_d=6, kind="reservation", name="Next Guest")
        r = self.recheckin(b)
        self.assertEqual(r.status_code, 200, r.content)

    def test_recheckin_locked_by_a_later_completed_stay(self):
        """The room already saw a whole later stay — this client is no longer
        the room's immediate occupant, so the undo stays shut."""
        b = self.book()
        self.assertEqual(self.checkout(b).status_code, 200)
        other = self.book(name="Next Guest")
        self.assertEqual(self.checkout(other).status_code, 200)
        r = self.recheckin(b)
        self.assertEqual(r.status_code, 400)

    def test_recheckin_on_credit_returns_in_house_owing(self):
        """A checkout that left a balance undoes too — the stay reopens with
        its booked bill still owed."""
        b = self.book(start_offset_h=-26, end_offset_d=2)
        self.assertEqual(self.pay(b, amount="5000", method="cash").status_code, 200)
        self.assertEqual(self.checkout(b).status_code, 200)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.CREDIT)
        r = self.recheckin(b)
        self.assertEqual(r.status_code, 200, r.content)
        j = self.get(b)
        self.assertEqual(j["status"], "occupied")
        # The restored 4-night span bills 20000 — the 5000 paid leaves 15000 due.
        self.assertEqual(Decimal(j["due"]), Decimal("15000"))
        # The client-credit lookup stops flagging them as out on credit.
        r = self.client.get("/api/bnb/bookings/client-credit/?key=ph:254712345678")
        self.assertEqual(Decimal(r.json()["owed"]), Decimal("0"))

    def test_recheckin_blocked_when_advance_already_spent(self):
        """The checkout's advance was already redeemed on the client's next
        stay — undoing would double the money, so it refuses."""
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        self.assertEqual(self.checkout(b, settle="keep").status_code, 200)
        b2 = self.book(room=make_room(self.branch, "Room 34", "5000"))
        self.assertEqual(self.client.post(f"/api/bnb/bookings/{b2.pk}/redeem-credit/").status_code, 200)
        r = self.recheckin(b)
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.COMPLETED)

    def test_live_and_cancelled_stays_cant_recheckin(self):
        b = self.book()
        self.assertEqual(self.recheckin(b).status_code, 400)
        self.assertEqual(self.client.post(f"/api/bnb/bookings/{b.pk}/cancel/").status_code, 200)
        self.assertEqual(self.recheckin(b).status_code, 400)

    def test_recheckin_after_full_stay_ran(self):
        """The booking ran its whole span — re-check-in still puts the guest
        back in house while the room is free, overdue like any late leaver."""
        b = self.book(start_offset_h=-26, end_offset_d=0)
        Booking.objects.filter(pk=b.pk).update(end=timezone.now() - timedelta(hours=2))
        b.refresh_from_db()
        self.assertEqual(self.checkout(b).status_code, 200)
        r = self.recheckin(b)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["status"], "occupied")
