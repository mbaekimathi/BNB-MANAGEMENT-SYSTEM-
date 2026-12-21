from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from bnb.models import Booking, BookingPayment, BookingPaymentCorrection, TillSession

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

    def test_backdated_paid_at_files_into_its_own_session(self):
        """No `till` pick — the session whose window held the paid time takes
        the money: collected on the 11th counts on the 11th, not the day it
        was typed in."""
        b = self.booking()
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.pay(b, amount="2000", method="cash", paid_at=inside.isoformat())
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.created_at, inside)

    def test_backdated_paid_at_counts_in_its_own_session_report(self):
        b = self.booking()
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.pay(b, amount="2000", method="cash", paid_at=inside.isoformat())
        self.assertEqual(r.status_code, 200, r.content)
        rows = {s["id"]: s for s in self.client.get("/api/bnb/tills/").json()}
        self.assertEqual(Decimal(rows[self.past.pk]["cash_in"]), Decimal("2000"))
        self.assertEqual(Decimal(rows[self.open.pk]["cash_in"]), Decimal("0"))

    def test_backdated_paid_at_collects_while_the_counter_is_shut(self):
        """The session covering the paid time stands in for an open till —
        yesterday's money needs no drawer today."""
        b = self.booking()
        self.close_open()
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.pay(b, amount="2000", method="cash", paid_at=inside.isoformat())
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.created_at, inside)

    def test_paid_at_between_sessions_recreates_the_gap(self):
        """A paid time no session covered — a gap between shifts — gets a
        session re-created around it: the new window spans only the gap, so
        the money counts when it moved and never overlaps a real session."""
        b = self.booking()
        gap = self.past.closed_at + timedelta(minutes=30)
        self.assertLess(gap, self.open.opened_at)
        r = self.pay(b, amount="2000", method="cash", paid_at=gap.isoformat())
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        session = TillSession.objects.get(
            branch=self.branch, opened_at__lte=gap, closed_at__gt=gap)
        self.assertNotIn(session.pk, (self.past.pk, self.open.pk))
        self.assertEqual(session.opened_at, self.past.closed_at)
        self.assertEqual(session.closed_at, self.open.opened_at)
        self.assertEqual(pay.created_at, gap)

    def test_backdated_to_a_day_the_till_never_ran_recreates_it(self):
        """A paid time on a day that never opened gets a full day session —
        the money counts on the day it was collected instead of being lost
        inside the till open now."""
        b = self.booking()
        when = timezone.now() - timedelta(days=3)
        r = self.pay(b, amount="2000", method="cash", paid_at=when.isoformat())
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        session = TillSession.objects.get(
            branch=self.branch, opened_at__lte=when, closed_at__gt=when)
        self.assertNotIn(session.pk, (self.past.pk, self.open.pk))
        self.assertIn("Re-created", session.note)
        self.assertEqual(pay.created_at, when)

    def test_recreated_day_session_counts_in_its_own_report(self):
        b = self.booking()
        when = timezone.now() - timedelta(days=3)
        self.pay(b, amount="2000", method="cash", paid_at=when.isoformat())
        rows = {s["id"]: s for s in self.client.get("/api/bnb/tills/").json()}
        session = TillSession.objects.get(
            branch=self.branch, opened_at__lte=when, closed_at__gt=when)
        self.assertEqual(Decimal(rows[session.pk]["cash_in"]), Decimal("2000"))
        self.assertEqual(Decimal(rows[self.open.pk]["cash_in"]), Decimal("0"))

    def test_edit_payment_needs_a_staff_code(self):
        """A correction asks whoever's signed in for a staff code — the
        ledger's audit row names the member, not just the account."""
        b = self.booking()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/edit-payment/", {
            "payment": pay.pk, "note": "Via Pam", "reason": "Check the code gate",
        }, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("staff_code", r.json())
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/edit-payment/", {
            "payment": pay.pk, "note": "Via Pam", "reason": "Check the code gate",
            "staff_code": "600600",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        cor = BookingPaymentCorrection.objects.get(payment=pay)
        self.assertEqual(cor.corrected_by, self.mate)

    def test_paid_at_inside_the_open_session_stamps_the_paid_time(self):
        TillSession.objects.filter(pk=self.open.pk).update(
            opened_at=timezone.now() - timedelta(hours=1))
        self.open.refresh_from_db()
        b = self.booking()
        at = timezone.now() - timedelta(minutes=30)
        r = self.pay(b, amount="2000", method="cash", paid_at=at.isoformat())
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.created_at, at)

    def test_correction_refiles_a_payment_stamped_in_the_wrong_session(self):
        """A payment recorded today for money paid inside yesterday's session
        re-files there on any correction — no `till` pick needed."""
        b = self.booking()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        inside = self.past.opened_at + timedelta(hours=1)
        pay.paid_at = inside
        pay.save(update_fields=["paid_at"])
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/edit-payment/", {
            "payment": pay.pk, "note": "Money came through Pam",
            "reason": "Attach the collector's note", "staff_code": "600600",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        pay.refresh_from_db()
        self.assertEqual(pay.created_at, inside)
        self.assertIn("created_at", r.json()["applied"]["changes"])

    def test_checkin_backdated_paid_at_files_into_its_own_session(self):
        b = self.booking(kind="reservation")
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/checkin/", {
            "amount": "2000", "method": "cash", "paid_at": inside.isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.created_at, inside)

    def test_nested_payment_backdated_files_without_a_pick(self):
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "reservation",
            "start": (timezone.now() + timedelta(days=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=3)).isoformat(),
            "payments": [{
                "guest": 0, "amount": "2000", "method": "cash",
                "paid_at": inside.isoformat(),
            }],
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        pay = BookingPayment.objects.get(booking_id=r.json()["id"])
        self.assertEqual(pay.created_at, inside)

    def test_resubmit_of_a_backdated_payment_is_still_caught(self):
        b = self.booking()
        inside = self.past.opened_at + timedelta(hours=1)
        body = {"amount": "2000", "method": "cash", "paid_at": inside.isoformat()}
        r = self.pay(b, **body)
        self.assertEqual(r.status_code, 200, r.content)
        r2 = self.pay(b, **body)
        self.assertEqual(r2.status_code, 400, r2.content)
        self.assertEqual(BookingPayment.objects.filter(booking=b).count(), 1)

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

    def test_edit_paid_at_to_today_refiles_into_the_open_session(self):
        """Correcting Time paid to now re-files the record stamp inside the
        open session — the amount counts on today's session report."""
        b = self.booking()
        self.pay(b, amount="500", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        # The record stands as filed inside the morning session.
        inside = self.past.opened_at + timedelta(hours=1)
        BookingPayment.objects.filter(pk=pay.pk).update(created_at=inside, paid_at=inside)
        pay.refresh_from_db()
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/edit-payment/", {
            "payment": pay.pk, "paid_at": timezone.now().isoformat(),
            "reason": "The money actually came in on this shift",
            "staff_code": "600600",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        pay.refresh_from_db()
        self.assertGreaterEqual(pay.created_at, self.open.opened_at)
        rows = {s["id"]: s for s in self.client.get("/api/bnb/tills/").json()}
        self.assertEqual(Decimal(rows[self.open.pk]["cash_in"]), Decimal("500"))
        self.assertEqual(Decimal(rows[self.past.pk]["cash_in"]), Decimal("0"))

    def test_echoed_created_at_does_not_block_the_refile(self):
        """A `created_at` sent back unchanged isn't a stamp correction — a
        paid-at move still re-files the record into its session."""
        b = self.booking()
        self.pay(b, amount="500", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        inside = self.past.opened_at + timedelta(hours=1)
        BookingPayment.objects.filter(pk=pay.pk).update(created_at=inside, paid_at=inside)
        pay.refresh_from_db()
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/edit-payment/", {
            "payment": pay.pk, "paid_at": timezone.now().isoformat(),
            "created_at": pay.created_at.isoformat(),
            "reason": "Only the paid time moved", "staff_code": "600600",
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        pay.refresh_from_db()
        self.assertGreaterEqual(pay.created_at, self.open.opened_at)

    def test_edit_payment_refiles_the_record(self):
        b = self.booking()
        self.pay(b, amount="2000", method="cash")
        pay = BookingPayment.objects.get(booking=b)
        inside = self.past.opened_at + timedelta(hours=1)
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/edit-payment/", {
            "payment": pay.pk, "paid_at": inside.isoformat(), "till": self.past.pk,
            "reason": "Pam took this on the morning shift", "staff_code": "600600",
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
