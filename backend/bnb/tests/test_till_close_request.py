from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Branch, TillSession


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


class TillCloseRequestTests(APITestCase):
    def setUp(self):
        self.branch = make_branch("West House", "111111")
        self.other = make_branch("East House", "222222")
        self.holder = make("400400", User.Role.BRANCH_RECEPTIONIST, branch=self.branch, first="Rea")
        self.waiting = make("500500", User.Role.BRANCH_RECEPTIONIST, branch=self.branch, first="Wes")
        self.outside = make("600600", User.Role.BRANCH_RECEPTIONIST, branch=self.other, first="Oli")
        self.till = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.holder)

    def test_current_returns_the_open_session(self):
        self.client.force_authenticate(self.waiting)
        r = self.client.get("/api/bnb/tills/current/")
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["id"], self.till.id)
        self.assertEqual(body["opened_by"], self.holder.id)
        self.assertIsNone(body["close_requested_by"])

    def test_current_is_null_with_no_open_till(self):
        self.client.force_authenticate(self.outside)
        r = self.client.get("/api/bnb/tills/current/")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIsNone(r.json())

    def test_colleague_can_request_a_close(self):
        self.client.force_authenticate(self.waiting)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/request-close/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["close_requested_by"], self.waiting.id)
        self.assertIsNotNone(body["close_requested_at"])

    def test_other_writes_stay_locked_for_non_owners(self):
        self.client.force_authenticate(self.waiting)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/drawings/", [{"method": "cash", "amount": 100}], format="json")
        self.assertEqual(r.status_code, 403, r.content)

    def test_holder_cannot_request_their_own_close(self):
        self.client.force_authenticate(self.holder)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/request-close/", {}, format="json")
        self.assertEqual(r.status_code, 400, r.content)

    def test_request_is_branch_scoped(self):
        self.client.force_authenticate(self.outside)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/request-close/", {}, format="json")
        self.assertEqual(r.status_code, 404, r.content)

    def test_holder_dismisses_the_request(self):
        self.till.close_requested_by = self.waiting
        self.till.close_requested_at = "2026-12-03T08:00:00Z"
        self.till.save(update_fields=["close_requested_by", "close_requested_at"])
        self.client.force_authenticate(self.holder)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/dismiss-request/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIsNone(r.json()["close_requested_by"])

    def test_non_holder_cannot_dismiss(self):
        self.till.close_requested_by = self.waiting
        self.till.close_requested_at = "2026-12-03T08:00:00Z"
        self.till.save(update_fields=["close_requested_by", "close_requested_at"])
        self.client.force_authenticate(self.waiting)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/dismiss-request/", {}, format="json")
        self.assertEqual(r.status_code, 403, r.content)

    def test_request_surfaces_in_the_full_session(self):
        self.client.force_authenticate(self.waiting)
        self.client.post(f"/api/bnb/tills/{self.till.id}/request-close/", {}, format="json")
        r = self.client.get("/api/bnb/tills/", {"open": "1"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()[0]["close_requested_by"], self.waiting.id)
        self.assertEqual(r.json()[0]["close_requested_by_name"], self.waiting.get_full_name())
