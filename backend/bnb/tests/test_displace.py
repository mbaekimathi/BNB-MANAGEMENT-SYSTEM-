from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Booking, BookingPayment, Branch, Room, TillSession


def make(code, role=User.Role.BRANCH_RECEPTIONIST, branch=None, first="Test"):
    return User.objects.create_user(
        code=code, password="pass-12345", first_name=first, last_name=code, email=f"{code}@x.test",
        phone="0700000000", role=role, status=User.Status.ACTIVE, branch=branch,
    )


def make_branch(name, code):
    branch = Branch(name=name, phone="0700000000", email=f"{code}@b.test", location="Nairobi", code=code)
    branch.set_password("pass-12345")
    branch.save()
    return branch


def make_room(branch, name, price="5000"):
    return Room.objects.create(branch=branch, name=name, room_type=Room.Type.TWIN, price=price)


class DisplaceTests(APITestCase):
    """Checking a client into a room a reservation still holds — the holding
    booking gives the room up: moved to another room, or left roomless with
    everything else on it untouched."""

    def setUp(self):
        self.branch = make_branch("West House", "111111")
        self.recep = make("400400", branch=self.branch, first="Rea")
        self.cottage = make_room(self.branch, "Cottage 1", "5000")
        self.other = make_room(self.branch, "Cottage 2", "3000")
        TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        self.client.force_authenticate(self.recep)

    def reserve(self, room=None, guest="Reserved Guest"):
        r = self.client.post("/api/bnb/bookings/", {
            "room": (room or self.cottage).id, "guest_name": guest, "guest_phone": "0712345678",
            "guests": 1, "kind": "reservation",
            "start": (timezone.now() + timedelta(hours=2)).isoformat(),
            "end": (timezone.now() + timedelta(days=2)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def checkin(self, room=None, **extra):
        return self.client.post("/api/bnb/bookings/", {
            "room": (room or self.cottage).id, "guest_name": "Walk In", "guest_phone": "0798765432",
            "guests": 1, "kind": "stay",
            "start": timezone.now().isoformat(),
            "end": (timezone.now() + timedelta(days=1)).isoformat(),
            **extra,
        }, format="json")

    def test_bump_leaves_booking_roomless(self):
        res = self.reserve()
        BookingPayment.objects.create(
            booking=res, amount=Decimal("2000"), method="mpesa", reference="PRE123", prepayment=True,
        )
        r = self.checkin(displace=res.pk, displace_to=None)
        self.assertEqual(r.status_code, 201, r.content)
        res.refresh_from_db()
        # Roomless, but everything else on the booking stands.
        self.assertIsNone(res.room_id)
        self.assertEqual(res.status, Booking.Status.RESERVED)
        self.assertEqual(res.payments.count(), 1)
        stay = Booking.objects.get(pk=r.json()["id"])
        self.assertEqual((stay.room_id, stay.status), (self.cottage.id, Booking.Status.OCCUPIED))

    def test_bump_moves_booking_to_another_room(self):
        res = self.reserve()
        r = self.checkin(displace=res.pk, displace_to=self.other.id)
        self.assertEqual(r.status_code, 201, r.content)
        res.refresh_from_db()
        self.assertEqual(res.room_id, self.other.id)
        self.assertEqual(res.status, Booking.Status.RESERVED)
        stay = Booking.objects.get(pk=r.json()["id"])
        self.assertEqual(stay.room_id, self.cottage.id)

    def test_reserved_room_still_blocked_without_displace(self):
        self.reserve()
        r = self.checkin()
        self.assertEqual(r.status_code, 400)
        self.assertIn("room", r.json())

    def test_displace_names_the_holding_booking(self):
        res = self.reserve()
        # Pointing at a different booking doesn't free the room.
        stray = self.reserve(room=self.other, guest="Stray Guest")
        r = self.checkin(displace=stray.pk, displace_to=None)
        self.assertEqual(r.status_code, 400)
        res.refresh_from_db()
        self.assertEqual(res.room_id, self.cottage.id)

    def test_occupied_room_cant_be_displaced(self):
        stay = self.checkin()
        self.assertEqual(stay.status_code, 201, stay.content)
        res = self.reserve(room=self.other)
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.cottage.id, "guest_name": "Second Walk In", "guest_phone": "0711111111",
            "guests": 1, "kind": "stay",
            "start": timezone.now().isoformat(),
            "end": (timezone.now() + timedelta(days=1)).isoformat(),
            "displace": res.pk, "displace_to": None,
        }, format="json")
        self.assertEqual(r.status_code, 400)

    def test_displace_to_must_be_free_over_their_window(self):
        res = self.reserve()
        self.reserve(room=self.other, guest="Other Guest")
        r = self.checkin(displace=res.pk, displace_to=self.other.id)
        self.assertEqual(r.status_code, 400)
        self.assertIn("displace_to", r.json())

    def test_displace_to_self_is_rejected(self):
        res = self.reserve()
        r = self.checkin(displace=res.pk, displace_to=self.cottage.id)
        self.assertEqual(r.status_code, 400)
        res.refresh_from_db()
        self.assertEqual(res.room_id, self.cottage.id)

    def test_reservation_can_take_a_bumped_room(self):
        res = self.reserve()
        r = self.checkin(displace=res.pk, displace_to=None)
        self.assertEqual(r.status_code, 201, r.content)
        res.refresh_from_db()
        # Roomless now — a later PATCH hands it another room, no clash.
        r2 = self.client.patch(f"/api/bnb/bookings/{res.pk}/", {"room": self.other.id}, format="json")
        self.assertEqual(r2.status_code, 200, r2.content)
        res.refresh_from_db()
        self.assertEqual(res.room_id, self.other.id)
