from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Branch, Expense, StockPurchase, TillDrawing, TillSession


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


class TillEditTests(APITestCase):
    """Edit rules — the holder fixes their open session; once closed only the
    branch manager may change it, closing balances included."""

    def setUp(self):
        self.branch = make_branch("West House", "111111")
        self.other = make_branch("East House", "222222")
        self.holder = make("400400", User.Role.BRANCH_RECEPTIONIST, branch=self.branch, first="Rea")
        self.waiting = make("500500", User.Role.BRANCH_RECEPTIONIST, branch=self.branch, first="Wes")
        self.outside_mgr = make("600600", User.Role.BRANCH_MANAGER, branch=self.other, first="Oli")
        self.manager = make("700700", User.Role.BRANCH_MANAGER, branch=self.branch, first="May")
        self.staffer = make("800800", User.Role.BRANCH_EMPLOYEE, branch=self.branch, first="Eli")
        self.till = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.holder)

    def _close(self):
        self.till.closed_at = timezone.now()
        self.till.closed_by = self.holder
        self.till.closing_count = Decimal("100")
        self.till.closing_mpesa = Decimal("50")
        self.till.save(update_fields=["closed_at", "closed_by", "closing_count", "closing_mpesa"])

    # ---- PATCH /tills/{id}/ -------------------------------------------------

    def test_holder_edits_opening_on_own_open_session(self):
        self.client.force_authenticate(self.holder)
        r = self.client.patch(f"/api/bnb/tills/{self.till.id}/",
                              {"opening_float": 250, "note": "betulkan float"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.till.refresh_from_db()
        self.assertEqual(self.till.opening_float, Decimal("250"))
        self.assertEqual(self.till.note, "betulkan float")

    def test_holder_cannot_edit_closing_fields(self):
        self.client.force_authenticate(self.holder)
        r = self.client.patch(f"/api/bnb/tills/{self.till.id}/",
                              {"closing_count": 999}, format="json")
        self.assertEqual(r.status_code, 403, r.content)

    def test_holder_locked_once_closed(self):
        self._close()
        self.client.force_authenticate(self.holder)
        r = self.client.patch(f"/api/bnb/tills/{self.till.id}/",
                              {"opening_float": 250}, format="json")
        self.assertEqual(r.status_code, 403, r.content)

    def test_manager_edits_everything_on_closed_session(self):
        self._close()
        self.client.force_authenticate(self.manager)
        r = self.client.patch(f"/api/bnb/tills/{self.till.id}/",
                              {"opening_float": 300, "closing_count": 420,
                               "closing_note": "kira semula"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.till.refresh_from_db()
        self.assertEqual(self.till.opening_float, Decimal("300"))
        self.assertEqual(self.till.closing_count, Decimal("420"))
        self.assertEqual(self.till.closing_note, "kira semula")

    def test_colleague_edits_shared_open_session(self):
        """The day session is the branch's — any receptionist on it corrects
        the opening balances while it's still open."""
        self.client.force_authenticate(self.waiting)
        r = self.client.patch(f"/api/bnb/tills/{self.till.id}/",
                              {"opening_float": 250}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.till.refresh_from_db()
        self.assertEqual(self.till.opening_float, Decimal("250"))

    def test_staff_cannot_patch(self):
        self.client.force_authenticate(self.staffer)
        r = self.client.patch(f"/api/bnb/tills/{self.till.id}/",
                              {"opening_float": 250}, format="json")
        self.assertEqual(r.status_code, 403, r.content)

    def test_other_branch_manager_scoped_out(self):
        self.client.force_authenticate(self.outside_mgr)
        r = self.client.patch(f"/api/bnb/tills/{self.till.id}/",
                              {"opening_float": 250}, format="json")
        self.assertEqual(r.status_code, 404, r.content)

    # ---- POST /tills/{id}/reopen/ -------------------------------------------

    def test_manager_reopens_closed_session(self):
        self._close()
        self.client.force_authenticate(self.manager)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/reopen/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.till.refresh_from_db()
        self.assertIsNone(self.till.closed_at)
        self.assertIsNone(self.till.closed_by)

    def test_receptionist_cannot_reopen(self):
        self._close()
        self.client.force_authenticate(self.holder)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/reopen/", {}, format="json")
        self.assertEqual(r.status_code, 403, r.content)

    def test_reopen_blocked_while_another_session_open(self):
        self._close()
        TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.waiting)
        self.client.force_authenticate(self.manager)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/reopen/", {}, format="json")
        self.assertEqual(r.status_code, 400, r.content)

    def test_reopen_rejects_still_open_session(self):
        self.client.force_authenticate(self.manager)
        r = self.client.post(f"/api/bnb/tills/{self.till.id}/reopen/", {}, format="json")
        self.assertEqual(r.status_code, 400, r.content)

    # ---- PATCH/DELETE /tills/{id}/drawings/{drawing_id}/ ---------------------

    def _drawing(self):
        return TillDrawing.objects.create(
            session=self.till, method=TillDrawing.Method.CASH,
            amount=Decimal("50"), reason="banking", created_by=self.holder,
        )

    def test_holder_edits_drawing_while_open(self):
        d = self._drawing()
        self.client.force_authenticate(self.holder)
        r = self.client.patch(f"/api/bnb/tills/{self.till.id}/drawings/{d.id}/",
                              {"amount": 75, "reason": "betul"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        d.refresh_from_db()
        self.assertEqual(d.amount, Decimal("75"))

    def test_holder_deletes_drawing_while_open(self):
        d = self._drawing()
        self.client.force_authenticate(self.holder)
        r = self.client.delete(f"/api/bnb/tills/{self.till.id}/drawings/{d.id}/")
        self.assertEqual(r.status_code, 204, r.content)
        self.assertFalse(TillDrawing.objects.filter(pk=d.id).exists())

    def test_holder_locked_on_drawing_once_closed(self):
        d = self._drawing()
        self._close()
        self.client.force_authenticate(self.holder)
        r = self.client.patch(f"/api/bnb/tills/{self.till.id}/drawings/{d.id}/",
                              {"amount": 75}, format="json")
        self.assertEqual(r.status_code, 403, r.content)

    def test_manager_edits_drawing_on_closed_session(self):
        d = self._drawing()
        self._close()
        self.client.force_authenticate(self.manager)
        r = self.client.patch(f"/api/bnb/tills/{self.till.id}/drawings/{d.id}/",
                              {"amount": 75}, format="json")
        self.assertEqual(r.status_code, 200, r.content)

    def test_manager_deletes_drawing_on_closed_session(self):
        d = self._drawing()
        self._close()
        self.client.force_authenticate(self.manager)
        r = self.client.delete(f"/api/bnb/tills/{self.till.id}/drawings/{d.id}/")
        self.assertEqual(r.status_code, 204, r.content)

    # ---- Expense / stock purchase session lock ------------------------------

    def test_expense_on_closed_session_locked_for_receptionist(self):
        self._close()
        exp = Expense.objects.create(
            branch=self.branch, session=self.till, name="Gas",
            amount=Decimal("20"), created_by=self.holder,
        )
        self.client.force_authenticate(self.holder)
        r = self.client.patch(f"/api/bnb/expenses/{exp.id}/", {"amount": 25}, format="json")
        self.assertEqual(r.status_code, 403, r.content)

    def test_expense_on_closed_session_open_for_manager(self):
        self._close()
        exp = Expense.objects.create(
            branch=self.branch, session=self.till, name="Gas",
            amount=Decimal("20"), created_by=self.holder,
        )
        self.client.force_authenticate(self.manager)
        r = self.client.patch(f"/api/bnb/expenses/{exp.id}/", {"amount": 25}, format="json")
        self.assertEqual(r.status_code, 200, r.content)

    def test_expense_on_open_session_editable_by_holder(self):
        exp = Expense.objects.create(
            branch=self.branch, session=self.till, name="Gas",
            amount=Decimal("20"), created_by=self.holder,
        )
        self.client.force_authenticate(self.holder)
        r = self.client.patch(f"/api/bnb/expenses/{exp.id}/", {"amount": 25}, format="json")
        self.assertEqual(r.status_code, 200, r.content)

    def test_purchase_on_closed_session_locked_for_receptionist(self):
        self._close()
        p = StockPurchase.objects.create(
            branch=self.branch, session=self.till, supplier_name="S",
            item="Towels", unit_price=Decimal("10"), created_by=self.holder,
        )
        self.client.force_authenticate(self.holder)
        r = self.client.delete(f"/api/bnb/stock-purchases/{p.id}/")
        self.assertEqual(r.status_code, 403, r.content)

    def test_purchase_on_closed_session_open_for_manager(self):
        self._close()
        p = StockPurchase.objects.create(
            branch=self.branch, session=self.till, supplier_name="S",
            item="Towels", unit_price=Decimal("10"), created_by=self.holder,
        )
        self.client.force_authenticate(self.manager)
        r = self.client.delete(f"/api/bnb/stock-purchases/{p.id}/")
        self.assertEqual(r.status_code, 204, r.content)
