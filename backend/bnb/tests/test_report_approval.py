from rest_framework.test import APITestCase

from accounts.models import User

from .test_change_room import make, make_branch


class ReportApprovalTests(APITestCase):
    """Printing/downloading/sharing a report needs the branch manager's
    6-digit code — the answer names them for the document's APPROVED stamp."""

    def setUp(self):
        self.branch = make_branch("North House", "333333")
        self.manager = make("900901", role=User.Role.BRANCH_MANAGER, branch=self.branch, first="Mia")
        self.recep = make("600600", branch=self.branch, first="Ria")
        self.other_branch = make_branch("Far House", "444444")
        self.abroad_manager = make("900902", role=User.Role.BRANCH_MANAGER, branch=self.other_branch, first="Ali")
        self.admin = make("100100", role=User.Role.ADMIN, first="Ada")

    def approve(self, code, **params):
        qs = "".join(f"?{k}={v}" for k, v in params.items())
        return self.client.post(f"/api/bnb/report-approval/{qs}", {"code": code}, format="json")

    def test_manager_code_approves(self):
        """The branch manager's own code signs the report off."""
        self.client.force_authenticate(self.recep)
        r = self.approve(self.manager.code)
        self.assertEqual(r.status_code, 200, r.content)
        data = r.json()
        self.assertEqual(data["approved_by"], self.manager.get_full_name())
        self.assertEqual(data["branch_name"], self.branch.name)
        self.assertIn("approved_at", data)

    def test_wrong_code_rejected(self):
        self.client.force_authenticate(self.recep)
        r = self.approve("123123")
        self.assertEqual(r.status_code, 400)
        self.assertIn("code", r.json())

    def test_non_manager_code_rejected(self):
        """A receptionist's code can't approve — only the branch manager's."""
        self.client.force_authenticate(self.recep)
        r = self.approve(self.recep.code)
        self.assertEqual(r.status_code, 400)
        self.assertIn("code", r.json())

    def test_other_branch_manager_rejected(self):
        """The code must belong to THIS branch's manager."""
        self.client.force_authenticate(self.recep)
        r = self.approve(self.abroad_manager.code)
        self.assertEqual(r.status_code, 400)
        self.assertIn("code", r.json())

    def test_manager_self_approves(self):
        self.client.force_authenticate(self.manager)
        r = self.approve(self.manager.code)
        self.assertEqual(r.status_code, 200, r.content)

    def test_shared_desk_scoped_to_its_branch(self):
        """The shared front desk's approval still lands on the branch it serves."""
        desk = make("800800", branch=self.branch, first="Desk")
        desk.reception_of = self.branch
        desk.save(update_fields=["reception_of"])
        self.client.force_authenticate(desk)
        r = self.approve(self.manager.code)
        self.assertEqual(r.status_code, 200, r.content)
        r = self.approve(self.abroad_manager.code)
        self.assertEqual(r.status_code, 400)

    def test_company_role_branch_scoped(self):
        """A company role reports on a picked branch — only that branch's
        manager approves."""
        self.client.force_authenticate(self.admin)
        r = self.approve(self.manager.code, branch=self.branch.id)
        self.assertEqual(r.status_code, 200, r.content)
        r = self.approve(self.abroad_manager.code, branch=self.branch.id)
        self.assertEqual(r.status_code, 400)
        r = self.approve(self.abroad_manager.code, branch=self.other_branch.id)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["branch_name"], self.other_branch.name)

    def test_company_role_all_branches(self):
        """A chain-wide report takes any branch manager's code."""
        self.client.force_authenticate(self.admin)
        r = self.approve(self.abroad_manager.code)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["branch_name"], self.other_branch.name)

    def test_bad_code_shape(self):
        self.client.force_authenticate(self.recep)
        r = self.approve("12")
        self.assertEqual(r.status_code, 400)
        self.assertIn("code", r.json())
