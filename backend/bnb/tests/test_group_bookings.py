from datetime import timedelta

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


class SingleGuestRegistrationTests(APITestCase):
    """Registration books one guest at a time — extra guests register as their
    own bookings; `companions` on create is rejected outright."""

    def setUp(self):
        self.branch = make_branch("West House", "111111")
        self.recep = make("400400", branch=self.branch, first="Rea")
        self.r1 = make_room(self.branch, "Cottage 1")
        self.r2 = make_room(self.branch, "Cottage 2")
        self.start = (timezone.now() + timedelta(hours=1)).isoformat()
        self.end = (timezone.now() + timedelta(days=2)).isoformat()
        # Check-ins are locked to an open till — the front desk opens one first.
        TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        self.client.force_authenticate(self.recep)

    def post(self, companions=None, payments=None, guests=1, room=None, name="Main Guest", phone="0712345678"):
        data = {
            "room": (room or self.r1).id, "guest_name": name, "guest_phone": phone,
            "guests": guests, "kind": "stay", "start": self.start, "end": self.end,
            "payments": payments or [],
        }
        if companions is not None:
            data["companions"] = companions
        return self.client.post("/api/bnb/bookings/", data, format="json")

    def test_companions_are_rejected_on_create(self):
        r = self.post(companions=[{"name": "Guest Two", "phone": "0722222222", "room": self.r2.id}], guests=2)
        self.assertEqual(r.status_code, 400)
        self.assertIn("companions", r.json())
        self.assertEqual(Booking.objects.count(), 0)

    def test_each_guest_registers_as_their_own_booking(self):
        """Two guests means two registrations — each booking holds one guest."""
        r1 = self.post()
        self.assertEqual(r1.status_code, 201, r1.content)
        r2 = self.post(room=self.r2, name="Guest Two", phone="0722222222")
        self.assertEqual(r2.status_code, 201, r2.content)
        self.assertEqual(Booking.objects.count(), 2)
        self.assertTrue(all(b.guests == 1 for b in Booking.objects.all()))
        self.assertFalse(Booking.objects.filter(companions__isnull=False).exists())

    def test_a_sent_headcount_still_registers_one_guest(self):
        """Even a `guests` bigger than 1 can't inflate the headcount — one
        registered guest per booking."""
        r = self.post(guests=4)
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(Booking.objects.get(pk=r.json()["id"]).guests, 1)

    def test_payments_can_only_point_at_the_registered_guest(self):
        r = self.post(payments=[
            {"guest": 0, "amount": "6000", "method": "cash"},
            {"guest": 1, "amount": "2000", "method": "cash"},
        ])
        self.assertEqual(r.status_code, 400)
        self.assertEqual(Booking.objects.count(), 0)

    def test_each_payment_gets_a_receipt_number(self):
        """Payments written through bulk_create skip save(), so the numbers
        are stamped on afterwards — one unique RCP- number per payment."""
        r = self.post(payments=[
            {"guest": 0, "amount": "6000", "method": "cash"},
            {"guest": 0, "amount": "1000", "method": "mpesa", "reference": "QAB123"},
        ])
        self.assertEqual(r.status_code, 201, r.content)
        numbers = list(BookingPayment.objects.values_list("receipt_number", flat=True))
        self.assertEqual(len(numbers), 2)
        self.assertTrue(all(n and n.startswith("RCP-") for n in numbers))
        self.assertEqual(len(set(numbers)), 2)

    def test_each_guest_checks_out_independently(self):
        self.post()
        r = self.post(room=self.r2, name="Guest Two", phone="0722222222")
        self.assertEqual(r.status_code, 201, r.content)
        member = Booking.objects.get(guest_name="Guest Two")
        out = self.client.post(f"/api/bnb/bookings/{member.id}/checkout/", {}, format="json")
        self.assertEqual(out.status_code, 200, out.content)
        member.refresh_from_db()
        # Nothing was collected on this guest — they leave on credit.
        self.assertEqual(member.status, "credit")
        # Only that client's room frees — the other booking stays live.
        self.assertEqual(Booking.objects.get(guest_name="Main Guest").status, "occupied")
        # Settling the balance afterwards flips the stay to completed.
        bill = out.json()["bill"]
        settle = self.client.post(
            f"/api/bnb/bookings/{member.id}/pay/", {"amount": bill, "method": "cash"}, format="json"
        )
        self.assertEqual(settle.status_code, 200, settle.content)
        member.refresh_from_db()
        self.assertEqual(member.status, "completed")
