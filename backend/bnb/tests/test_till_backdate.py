from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from bnb.models import Booking, BookingPayment, TillSession

from .test_change_room import make, make_branch, make_room


class TillBackdateTests(APITestCase):
    """A `till` pick files money into a named session — backdated payments land
    in the till of the receptionist who held them, not the one open now. The
    till report buckets payments by `created_at`, so the pick stamps the record
    inside that session's window."""

    def setUp(self):
        self.branch = make_branch("East House", "222222")
        self.other_branch = make_branch("West House", "333333")
        self.recep = make("500500", branch=self.branch, first="Pam")
        self.mate = make("600600", branch=self.branch, first="Oti")
        self.room = make_room(self.branch, "Suite 1", "5000")
        # Pam's session ran this morning and is closed; Oti's is open now.
        self.past = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        TillSession.objects.filter(pk=self.past.pk).update(
            opened_at=timezone.now() - timedelta(hours=8),
            closed_at=timezone.now() - timedelta(hours=4),
        )
        self.past.refresh_from_db()
        self.open = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.mate)
        self.client.force_authenticate(self.mate)

    def booking(self, kind="stay"):
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": kind,
            "start": (timezone.now() - timedelta(hours=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=3)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def pay(self, booking, **data):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/pay/", data, format="json")

    def close_open(self):
        TillSession.objects.filter(pk=self.open.pk).update(closed_at=timezone.now())
        self.open.refresh_from_db()

    def test_pay_files_into_picked_till(self):
        b = self.booking()
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.pay(b, amount="2000", method="cash", paid_at=inside.isoformat(), till=self.past.pk)
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.created_at, inside)
        self.assertGreaterEqual(pay.created_at, self.past.opened_at)
        self.assertLess(pay.created_at, self.past.closed_at)

    def test_paid_at_outside_window_clamps_to_the_edge(self):
        b = self.booking()
        # Paid before the session even opened — the stamp lands on its first tick.
        r = self.pay(b, amount="2000", method="cash",
                     paid_at=(self.past.opened_at - timedelta(hours=2)).isoformat(), till=self.past.pk)
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.created_at, self.past.opened_at)

    def test_picked_till_counts_in_its_own_report(self):
        b = self.booking()
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.pay(b, amount="2000", method="cash", paid_at=inside.isoformat(), till=self.past.pk)
        self.assertEqual(r.status_code, 200, r.content)
        rows = {s["id"]: s for s in self.client.get("/api/bnb/tills/").json()}
        self.assertEqual(Decimal(rows[self.past.pk]["cash_in"]), Decimal("2000"))
        self.assertEqual(Decimal(rows[self.open.pk]["cash_in"]), Decimal("0"))

    def test_till_pick_collects_while_the_counter_is_shut(self):
        b = self.booking()
        self.close_open()
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.pay(b, amount="2000", method="cash", paid_at=inside.isoformat(), till=self.past.pk)
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.created_at, inside)

    def test_closed_counter_without_a_pick_is_still_blocked(self):
        b = self.booking()
        self.close_open()
        r = self.pay(b, amount="2000", method="cash")
        self.assertEqual(r.status_code, 400)
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())

    def test_till_from_another_branch_rejected(self):
        b = self.booking()
        foreign = TillSession.objects.create(branch=self.other_branch, opening_float=0, opened_by=self.mate)
        r = self.pay(b, amount="2000", method="cash", till=foreign.pk)
        self.assertEqual(r.status_code, 400)
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())

    def test_checkin_files_into_picked_till(self):
        b = self.booking(kind="reservation")
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/checkin/", {
            "amount": "2000", "method": "cash",
            "paid_at": inside.isoformat(), "till": self.past.pk,
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.created_at, inside)

    def test_edit_payment_refiles_the_record(self):
        b = self.booking()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/edit-payment/", {
            "payment": pay.pk, "paid_at": inside.isoformat(), "till": self.past.pk,
            "reason": "Pam took this on the morning shift",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        pay.refresh_from_db()
        self.assertEqual(pay.created_at, inside)
        self.assertIn("created_at", r.json()["applied"]["changes"])

    def test_nested_booking_payment_files_into_picked_till(self):
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "reservation",
            "start": (timezone.now() + timedelta(days=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=3)).isoformat(),
            "payments": [{
                "guest": 0, "amount": "2000", "method": "cash",
                "paid_at": inside.isoformat(), "till": self.past.pk,
            }],
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        pay = BookingPayment.objects.get(booking_id=r.json()["id"])
        self.assertEqual(pay.created_at, inside)

    def test_register_while_shut_needs_every_money_row_targeted(self):
        self.close_open()
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": timezone.now().isoformat(),
            "end": (timezone.now() + timedelta(days=2)).isoformat(),
            "payments": [{
                "guest": 0, "amount": "2000", "method": "cash",
                "paid_at": inside.isoformat(), "till": self.past.pk,
            }],
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        # An untargeted money row still needs the drawer.
        r2 = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Second Guest", "guest_phone": "0712345679",
            "guests": 1, "kind": "stay",
            "start": (timezone.now() + timedelta(days=5)).isoformat(),
            "end": (timezone.now() + timedelta(days=7)).isoformat(),
            "payments": [{"guest": 0, "amount": "2000", "method": "cash"}],
        }, format="json")
        self.assertEqual(r2.status_code, 400)

    def test_split_payment_stamps_both_legs(self):
        b = self.booking()
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.pay(b, payments=[
            {"amount": "1200", "method": "cash"},
            {"amount": "800", "method": "mpesa", "reference": "QBX7TEST01"},
        ], paid_at=inside.isoformat(), till=self.past.pk)
        self.assertEqual(r.status_code, 200, r.content)
        pays = BookingPayment.objects.filter(booking=b).order_by("pk")
        self.assertEqual(pays.count(), 2)
        for p in pays:
            self.assertEqual(p.created_at, inside)
