from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from bnb.models import Booking, BookingPayment, Room, TillSession

from .test_change_room import make, make_branch, make_room


class ConvertStayTests(APITestCase):
    """A live day rest becoming a checked-in stay — the desk keeps or swaps the
    room, `nights` re-prices the bill from the booked start, and money already
    paid carries over so a higher stay price collects a top-up in the same call."""

    def setUp(self):
        self.branch = make_branch("North House", "333333")
        self.recep = make("600600", branch=self.branch, first="Con")
        self.room = Room.objects.create(
            branch=self.branch, name="Annex 1", room_type=Room.Type.TWIN,
            price="4000", day_rest_price="1500",
        )
        self.dear = make_room(self.branch, "Annex 2", "7000")
        # Money in needs an open till — the front desk opens one first.
        TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        self.client.force_authenticate(self.recep)

    def day_rest(self, room=None, paid=None, status="occupied"):
        r = self.client.post("/api/bnb/bookings/", {
            "room": (room or self.room).id, "guest_name": "Day Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "day_rest", "status": status,
            "start": (timezone.now() - timedelta(hours=1)).isoformat(),
            "end": (timezone.now() + timedelta(hours=3)).isoformat(),
            "payments": [{"guest": 0, "amount": paid, "method": "cash"}] if paid else [],
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def convert(self, booking, **data):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/convert/", data, format="json")

    def test_convert_keeps_room_and_reprices(self):
        # The 4-hour day rest becomes a stay — end pushes out a day from the
        # booked start, and the flat 1500 bill reprices to the night's 4000.
        b = self.day_rest()
        end = b.start + timedelta(days=1)
        r = self.convert(b, nights=1)
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual((b.kind, b.status), (Booking.Kind.STAY, Booking.Status.OCCUPIED))
        self.assertEqual(b.end, end)
        self.assertEqual(b.bill_total, Decimal("4000"))

    def test_convert_collects_topup(self):
        # 1500 paid on the day rest counts toward the 4000 stay — the desk
        # collects the 2500 shortfall in the same call.
        b = self.day_rest(paid=1500)
        r = self.convert(b, nights=1, amount="2500", method="mpesa", reference="TOP123")
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b, method="mpesa")
        self.assertEqual((pay.amount, pay.reference), (Decimal("2500"), "TOP123"))
        self.assertEqual(r.json()["applied"]["topup"], "2500.00")

    def test_convert_swaps_room_and_rate(self):
        # A different room at an agreed rate — 2 nights at 6000.
        b = self.day_rest()
        r = self.convert(b, room=self.dear.id, nights=2, rate="6000")
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual((b.room_id, b.rate), (self.dear.id, Decimal("6000")))
        self.assertEqual(b.end, b.start + timedelta(days=2))
        self.assertEqual(b.bill_total, Decimal("12000"))

    def test_convert_reserved_checks_in(self):
        # A day rest booked ahead converts straight into an occupied stay.
        b = self.day_rest(status="reserved")
        r = self.convert(b, nights=1)
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)

    def test_convert_pay_later_marker(self):
        # 'later' writes a zero marker — the shortfall stays on the bill.
        b = self.day_rest(paid=1500)
        r = self.convert(b, nights=1, method="later")
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b, method="later")
        self.assertEqual(pay.amount, Decimal("0"))

    def test_convert_room_taken_blocks(self):
        # Another live booking on the only room past the day rest means the
        # guest must move — converting on the same room fails.
        b = self.day_rest()
        self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Next Guest", "guests": 1, "kind": "stay",
            "start": (timezone.now() + timedelta(hours=5)).isoformat(),
            "end": (timezone.now() + timedelta(days=2)).isoformat(),
        }, format="json")
        r = self.convert(b, nights=1)
        self.assertEqual(r.status_code, 400, r.content)

    def test_convert_guards(self):
        # Only day rests convert — a stay, and a finished day rest, both refuse.
        stay = self.client.post("/api/bnb/bookings/", {
            "room": self.dear.id, "guest_name": "Stay Guest", "guests": 1, "kind": "stay",
            "start": timezone.now().isoformat(),
            "end": (timezone.now() + timedelta(days=1)).isoformat(),
        }, format="json")
        self.assertEqual(self.convert(Booking.objects.get(pk=stay.json()["id"])).status_code, 400)
        b = self.day_rest()
        b.status = Booking.Status.COMPLETED
        b.save(update_fields=["status"])
        self.assertEqual(self.convert(b).status_code, 400)
        # Money named without a channel — and a pay-later marker with one — refuse.
        b2 = self.day_rest()  # self.room is free again — b checked out completed
        self.assertEqual(self.convert(b2, amount="100").status_code, 400)
        self.assertEqual(self.convert(b2, method="later", amount="100").status_code, 400)
        # Collecting with the till closed fails.
        TillSession.objects.filter(branch=self.branch).delete()
        self.assertEqual(self.convert(b2, amount="100", method="cash").status_code, 400)
