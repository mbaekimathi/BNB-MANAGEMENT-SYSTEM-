from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Booking, BookingPayment, Expense, TillSession
from hr.models import Attendance

from .test_change_room import make, make_branch, make_room


class StaffCodeTests(APITestCase):
    """The shared front-desk account (reception_of set) must key a
    receptionist's 6-digit `staff_code` on desk writes — the record files
    under that receptionist inside the open till's window. A personal
    account may send one to file the record under another member of staff;
    without one it stands alone."""

    def setUp(self):
        self.branch = make_branch("North House", "333333")
        self.recep = make("600600", branch=self.branch, first="Ria")
        self.other = make("700700", branch=self.branch, first="Ola")
        self.abroad = make("900900", branch=make_branch("Far House", "444444"), first="Ali")
        self.desk = make("800800", branch=self.branch, first="Desk")
        self.desk.reception_of = self.branch
        self.desk.save(update_fields=["reception_of"])
        self.room = make_room(self.branch, "Room 1", "5000")

    def open_till(self, holder):
        return TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=holder)

    def book(self, **extra):
        return self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": (timezone.now() - timedelta(hours=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=2)).isoformat(),
            **extra,
        }, format="json")

    def test_desk_requires_code(self):
        """The shared desk account can't take a booking anonymously."""
        self.open_till(self.desk)
        self.client.force_authenticate(self.desk)
        r = self.book()
        self.assertEqual(r.status_code, 400)
        self.assertIn("staff_code", r.json())
        self.assertFalse(Booking.objects.exists())

    def test_desk_code_files_under_member(self):
        """The booking — and the money it collected — name the code's owner."""
        self.open_till(self.desk)
        self.client.force_authenticate(self.desk)
        r = self.book(staff_code=self.other.code, payments=[{"amount": "1000", "method": "cash"}])
        self.assertEqual(r.status_code, 201, r.content)
        b = Booking.objects.get(pk=r.json()["id"])
        self.assertEqual(b.created_by, self.other)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.created_by, self.other)
        self.assertEqual(r.json()["payments"][0]["created_by_name"], pay.created_by.get_full_name())

    def test_desk_wrong_code(self):
        self.open_till(self.desk)
        self.client.force_authenticate(self.desk)
        r = self.book(staff_code="123123")
        self.assertEqual(r.status_code, 400)
        self.assertIn("staff_code", r.json())

    def test_desk_other_branch_code(self):
        """A member allocated to another branch can't approve here."""
        self.open_till(self.desk)
        self.client.force_authenticate(self.desk)
        r = self.book(staff_code=self.abroad.code)
        self.assertEqual(r.status_code, 400)
        self.assertIn("staff_code", r.json())

    def test_desk_write_needs_a_receptionists_code(self):
        """Only a receptionist approves at the front desk — a manager's or
        another role's code can't file the desk's work."""
        manager = make("900901", role=User.Role.BRANCH_MANAGER, branch=self.branch, first="Mia")
        housekeeper = make("500501", role=User.Role.BRANCH_HOUSEKEEPING, branch=self.branch, first="Hil")
        self.open_till(self.desk)
        self.client.force_authenticate(self.desk)
        for code in (manager.code, housekeeper.code):
            r = self.book(staff_code=code)
            self.assertEqual(r.status_code, 400)
            self.assertIn("staff_code", r.json())
        self.assertFalse(Booking.objects.exists())
        r = self.book(staff_code=self.recep.code)
        self.assertEqual(r.status_code, 201, r.content)

    def test_personal_without_code_stands_alone(self):
        """A personal account's write still works with no code — itself is the actor."""
        self.open_till(self.recep)
        self.client.force_authenticate(self.recep)
        r = self.book()
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(Booking.objects.get(pk=r.json()["id"]).created_by, self.recep)

    def test_personal_with_code_delegates(self):
        """A personal account may file a write under a colleague's code."""
        self.open_till(self.recep)
        self.client.force_authenticate(self.recep)
        r = self.book(staff_code=self.other.code)
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(Booking.objects.get(pk=r.json()["id"]).created_by, self.other)

    def test_desk_pay_files_under_member(self):
        """A payment the desk collects files under the code's owner."""
        self.open_till(self.desk)
        b = Booking.objects.create(
            branch=self.branch, room=self.room, guest_name="Main Guest", guest_phone="0712345678",
            guests=1, kind=Booking.Kind.STAY, status=Booking.Status.OCCUPIED,
            start=timezone.now() - timedelta(hours=1), end=timezone.now() + timedelta(days=2),
            created_by=self.recep,
        )
        self.client.force_authenticate(self.desk)
        r = self.client.post(
            f"/api/bnb/bookings/{b.pk}/pay/",
            {"amount": "2000", "method": "cash", "staff_code": self.other.code},
            format="json",
        )
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual((pay.amount, pay.created_by), (Decimal("2000"), self.other))

    def test_desk_expense_files_under_member(self):
        """An expense registered at the desk names the code's owner and files
        inside the till the desk holds open."""
        session = self.open_till(self.desk)
        self.client.force_authenticate(self.desk)
        r = self.client.post("/api/bnb/expenses/", {
            "category": "supplies", "name": "Water", "amount": "500",
            "supplier_name": "Shop", "payment_status": "paid",
            "staff_code": self.other.code,
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        exp = Expense.objects.get(pk=r.json()["id"])
        self.assertEqual((exp.created_by, exp.session), (self.other, session))

    def test_desk_open_needs_a_members_code(self):
        """Opening the till is the on-shift member's clock-in — a shared desk
        can't open it codelessly, the code names whose session it is."""
        self.client.force_authenticate(self.desk)
        r = self.client.post("/api/bnb/tills/open/", {"opening_float": "1000"}, format="json")
        self.assertEqual(r.status_code, 400, r.content)
        self.assertIn("staff_code", r.json())
        self.assertFalse(TillSession.objects.exists())

    def test_desk_open_code_still_names_the_shift(self):
        """A code sent on open marks whose shift the day started with — the
        session itself still holds the desk account."""
        self.client.force_authenticate(self.desk)
        r = self.client.post(
            "/api/bnb/tills/open/", {"opening_float": "1000", "staff_code": self.other.code}, format="json"
        )
        self.assertEqual(r.status_code, 201, r.content)
        s = TillSession.objects.get(pk=r.json()["id"])
        self.assertEqual(s.opened_by, self.desk)
        rec = Attendance.objects.get(employee=self.other)
        self.assertIsNotNone(rec.clock_in)
        self.assertFalse(Attendance.objects.filter(employee=self.desk).exists())

    def test_personal_open_needs_their_code(self):
        """A personal receptionist clocks in the same way — the till opens
        only with a member's code and the session is held under them."""
        self.client.force_authenticate(self.recep)
        r = self.client.post("/api/bnb/tills/open/", {"opening_float": "1000"}, format="json")
        self.assertEqual(r.status_code, 400, r.content)
        r = self.client.post(
            "/api/bnb/tills/open/", {"opening_float": "1000", "staff_code": self.recep.code}, format="json"
        )
        self.assertEqual(r.status_code, 201, r.content)
        s = TillSession.objects.get(pk=r.json()["id"])
        self.assertEqual(s.opened_by, self.recep)
        self.assertIsNotNone(Attendance.objects.get(employee=self.recep).clock_in)

    def test_close_clocks_out_the_receptionists_on_shift(self):
        """Ending the day clocks out the receptionists still on shift — the
        day session is the desk's shift. Other roles keep their own
        attendance: a housekeeper clocked in isn't stamped out by the till.
        The close itself still files under the member whose code confirmed."""
        hk = make("500500", role=User.Role.BRANCH_HOUSEKEEPING, branch=self.branch, first="Hil")
        Attendance.objects.create(
            employee=hk, date=timezone.localdate(), clock_in=timezone.localtime().time(),
            recorded_by=hk,
        )
        self.client.force_authenticate(self.desk)
        self.client.post(
            "/api/bnb/tills/open/", {"opening_float": "1000", "staff_code": self.other.code}, format="json"
        )
        s = TillSession.objects.get()
        r = self.client.post(
            f"/api/bnb/tills/{s.id}/close/",
            {"closing_count": "1000", "staff_code": self.recep.code}, format="json"
        )
        self.assertEqual(r.status_code, 200, r.content)
        s.refresh_from_db()
        self.assertEqual(s.closed_by, self.recep)
        # `other` clocked in when the day opened — the day's end stamps them out.
        self.assertIsNotNone(Attendance.objects.get(employee=self.other).clock_out)
        # A non-receptionist's shift isn't the desk's — it stays open.
        self.assertIsNone(Attendance.objects.get(employee=hk).clock_out)

    def test_desk_code_is_no_members(self):
        """The shared account's own internal code can't approve desk writes —
        it isn't a staff member."""
        self.open_till(self.desk)
        self.client.force_authenticate(self.desk)
        r = self.book(staff_code=self.desk.code)
        self.assertEqual(r.status_code, 400)
        self.assertIn("staff_code", r.json())
