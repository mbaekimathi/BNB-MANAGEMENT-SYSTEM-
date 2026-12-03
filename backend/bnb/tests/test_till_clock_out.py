from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Branch, TillSession
from hr.models import Attendance


def make(code, role=User.Role.BRANCH_EMPLOYEE, status=User.Status.ACTIVE, branch=None, first="Test"):
    return User.objects.create_user(
        code=code, password="pass-12345", first_name=first, last_name=code, email=f"{code}@x.test",
        phone="0700000000", role=role, status=status, branch=branch,
    )


def make_branch(name, code):
    branch = Branch(name=name, phone="0700000000", email=f"{code}@b.test", location="Nairobi", code=code)
    branch.set_password("pass-12345")
    branch.save()
    return branch


class TillClockOutTests(APITestCase):
    def setUp(self):
        self.branch = make_branch("West House", "111111")
        self.other = make_branch("East House", "222222")
        self.holder = make("400400", User.Role.BRANCH_RECEPTIONIST, branch=self.branch, first="Rea")
        self.waiting = make("500500", User.Role.BRANCH_RECEPTIONIST, branch=self.branch, first="Wes")
        self.outside = make("600600", User.Role.BRANCH_RECEPTIONIST, branch=self.other, first="Oli")
        self.manager = make("700700", User.Role.BRANCH_MANAGER, branch=self.branch, first="May")
        self.staffer = make("800800", User.Role.BRANCH_EMPLOYEE, branch=self.branch, first="Eli")
        self.till = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.holder)

    def test_colleague_clocks_the_holder_out(self):
        self.till.close_requested_by = self.waiting
        self.till.close_requested_at = "2026-12-03T08:00:00Z"
        self.till.save(update_fields=["close_requested_by", "close_requested_at"])
        self.client.force_authenticate(self.waiting)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/clock-out/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.till.refresh_from_db()
        self.assertIsNotNone(self.till.closed_at)
        self.assertEqual(self.till.closed_by, self.waiting)
        self.assertIsNone(self.till.closing_count)  # uncounted — the requester isn't holding the money
        self.assertIn(self.waiting.get_full_name(), self.till.closing_note)
        self.assertIsNone(self.till.close_requested_by)

    def test_clock_out_ends_the_holders_shift(self):
        Attendance.objects.create(
            employee=self.holder, date=timezone.localdate(), clock_in="08:00",
            status=Attendance.Status.PRESENT, recorded_by=self.holder,
        )
        self.client.force_authenticate(self.waiting)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/clock-out/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIsNotNone(Attendance.objects.get(employee=self.holder).clock_out)

    def test_the_till_is_free_afterwards(self):
        self.client.force_authenticate(self.waiting)
        self.client.post(f"/api/bnb/tills/{self.till.id}/clock-out/", {}, format="json")
        r = self.client.get("/api/bnb/tills/current/")
        self.assertIsNone(r.json())

    def test_holder_cannot_clock_out_their_own_session(self):
        self.client.force_authenticate(self.holder)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/clock-out/", {}, format="json")
        self.assertEqual(r.status_code, 400, r.content)

    def test_other_branch_is_scoped_out(self):
        self.client.force_authenticate(self.outside)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/clock-out/", {}, format="json")
        self.assertEqual(r.status_code, 404, r.content)

    def test_non_receptionist_cannot_clock_out(self):
        self.client.force_authenticate(self.staffer)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/clock-out/", {}, format="json")
        self.assertEqual(r.status_code, 403, r.content)

    def test_manager_uses_the_counted_close_instead(self):
        self.client.force_authenticate(self.manager)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/clock-out/", {}, format="json")
        self.assertEqual(r.status_code, 403, r.content)

    def test_colleague_clocks_out_with_counts(self):
        self.client.force_authenticate(self.waiting)
        r = self.client.post(
            f"/api/bnb/tills/{self.till.id}/clock-out/",
            {"closing_count": 1200, "closing_mpesa": 450, "closing_card": 0, "closing_note": "Float verified."},
            format="json",
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.till.refresh_from_db()
        self.assertEqual(str(self.till.closing_count), "1200.00")
        self.assertEqual(str(self.till.closing_mpesa), "450.00")
        self.assertEqual(str(self.till.closing_card), "0.00")
        self.assertIn(self.waiting.get_full_name(), self.till.closing_note)
        self.assertIn("Float verified.", self.till.closing_note)
        self.assertNotIn("uncounted", self.till.closing_note)

    def test_partial_counts_stay_partial(self):
        self.client.force_authenticate(self.waiting)
        r = self.client.post(
            f"/api/bnb/tills/{self.till.id}/clock-out/",
            {"closing_mpesa": 450},
            format="json",
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.till.refresh_from_db()
        self.assertIsNone(self.till.closing_count)
        self.assertEqual(str(self.till.closing_mpesa), "450.00")
        self.assertNotIn("uncounted", self.till.closing_note)

    def test_bad_counts_are_rejected(self):
        self.client.force_authenticate(self.waiting)
        r = self.client.post(
            f"/api/bnb/tills/{self.till.id}/clock-out/",
            {"closing_count": -10},
            format="json",
        )
        self.assertEqual(r.status_code, 400, r.content)
        self.till.refresh_from_db()
        self.assertIsNone(self.till.closed_at)

    def test_closed_session_cant_clock_out_again(self):
        self.till.closed_at = timezone.now()
        self.till.closed_by = self.holder
        self.till.save(update_fields=["closed_at", "closed_by"])
        self.client.force_authenticate(self.waiting)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/clock-out/", {}, format="json")
        self.assertEqual(r.status_code, 400, r.content)
