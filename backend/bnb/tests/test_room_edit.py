from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Booking, TillSession

from .test_change_room import make, make_branch, make_room


class RoomEditTests(APITestCase):
    """Re-pricing a room card — stays already taken keep the rate they were
    booked under; only unstarted reservations track the new price. The money
    rollups bill the agreed rate like `bill_total`, not the room's card."""

    def setUp(self):
        self.branch = make_branch("East House", "222222")
        self.manager = make("700700", role=User.Role.BRANCH_MANAGER, branch=self.branch, first="Mara")
        self.room = make_room(self.branch, "Room 1", "5000")
        TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.manager)
        self.client.force_authenticate(self.manager)

    def book(self, room=None, kind="stay", status=None, start_h=-1, end_d=3, rate=None):
        payload = {
            "room": (room or self.room).id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": kind,
            "start": (timezone.now() + timedelta(hours=start_h)).isoformat(),
            "end": (timezone.now() + timedelta(days=end_d)).isoformat(),
        }
        if rate is not None:
            payload["rate"] = rate
        r = self.client.post("/api/bnb/bookings/", payload, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        b = Booking.objects.get(pk=r.json()["id"])
        if status:
            b.status = status
            b.save(update_fields=["status"])
        return b

    def patch_room(self, **fields):
        r = self.client.patch(f"/api/bnb/rooms/{self.room.pk}/", fields, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        return r

    def test_price_edit_freezes_taken_stays(self):
        """An occupied stay with no settled rate keeps billing the old card —
        its `rate` is frozen to the price it was booked under."""
        b = self.book(status=Booking.Status.OCCUPIED)
        self.patch_room(price="7000")
        b.refresh_from_db()
        self.assertEqual(b.rate, Decimal("5000"))
        self.assertEqual(b.bill_total, Decimal("20000"))  # 4 nights × the old 5000

    def test_price_edit_leaves_reservations_tracking(self):
        """A reservation that hasn't started isn't settled yet — it keeps a
        blank rate and follows the new card."""
        b = self.book(status=Booking.Status.RESERVED)
        self.patch_room(price="7000")
        b.refresh_from_db()
        self.assertIsNone(b.rate)
        self.assertEqual(b.bill_total, Decimal("28000"))  # 4 nights × the new 7000

    def test_price_edit_keeps_settled_rates(self):
        """A stay with an agreed rate is untouched by the card edit."""
        b = self.book(status=Booking.Status.OCCUPIED, rate="4000")
        self.patch_room(price="7000")
        b.refresh_from_db()
        self.assertEqual(b.rate, Decimal("4000"))

    def test_day_rest_edit_freezes_flat_card(self):
        """Day rests bill flat at the day-rest card — editing it freezes that
        card on rests already taken, not the nightly price."""
        self.room.day_rest_price = Decimal("1500")
        self.room.save(update_fields=["day_rest_price"])
        b = self.book(kind="day_rest", status=Booking.Status.COMPLETED)
        self.patch_room(day_rest_price="2000")
        b.refresh_from_db()
        self.assertEqual(b.rate, Decimal("1500"))
        self.assertEqual(b.bill_total, Decimal("1500"))

    def test_accounts_rollup_bills_agreed_rate(self):
        """The per-room rollup bills the settled rate, not the room's card."""
        self.book(status=Booking.Status.OCCUPIED, rate="4000", end_d=2)  # 3 nights × 4000
        rows = {r["room"]: r for r in self.client.get("/api/bnb/bookings/accounts/").json()}
        self.assertEqual(Decimal(str(rows[self.room.pk]["billed"])), Decimal("12000"))

    def test_clients_rollup_bills_agreed_rate(self):
        """The clients rollup bills the settled rate too — the same figure the
        room report and the guest's own bill show."""
        self.book(status=Booking.Status.OCCUPIED, rate="4000", end_d=2)
        rows = self.client.get("/api/bnb/bookings/clients/").json()["clients"]
        self.assertEqual(Decimal(str(rows[0]["billed"])), Decimal("12000"))

    def test_accounts_rollup_bills_day_rest_card(self):
        """A day rest bills once at the flat card even when the stay spans
        midnight — never nights × the nightly price."""
        self.room.day_rest_price = Decimal("1500")
        self.room.save(update_fields=["day_rest_price"])
        self.book(kind="day_rest", status=Booking.Status.COMPLETED, start_h=-30, end_d=1)
        rows = {r["room"]: r for r in self.client.get("/api/bnb/bookings/accounts/").json()}
        self.assertEqual(Decimal(str(rows[self.room.pk]["billed"])), Decimal("1500"))
