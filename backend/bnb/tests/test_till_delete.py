from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Booking, BookingPayment, Expense, KioskReceipt, TillDrawing, TillSession

from .test_change_room import make, make_branch, make_room


class TillDeleteTests(APITestCase):
    """Delete rules — a session can only be dropped while it saw no business:
    no room booking, payment, drawing, spend or kiosk sale inside its window.
    Only the branch manager may delete; the list's `deletable` flag drives
    whether the action shows."""

    def setUp(self):
        self.branch = make_branch("West House", "111111")
        self.other = make_branch("East House", "222222")
        self.holder = make("400400", User.Role.BRANCH_RECEPTIONIST, branch=self.branch, first="Rea")
        self.staffer = make("800800", User.Role.BRANCH_EMPLOYEE, branch=self.branch, first="Eli")
        self.manager = make("700700", User.Role.BRANCH_MANAGER, branch=self.branch, first="May")
        self.outside_mgr = make("600600", User.Role.BRANCH_MANAGER, branch=self.other, first="Oli")
        self.room = make_room(self.branch, "Suite 1", "5000")
        self.till = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.holder)
        # Opened four hours ago and still open — tests close or fill it.
        TillSession.objects.filter(pk=self.till.pk).update(opened_at=timezone.now() - timedelta(hours=4))
        self.till.refresh_from_db()

    def _delete(self, user, pk=None):
        self.client.force_authenticate(user)
        return self.client.delete(f"/api/bnb/tills/{pk or self.till.id}/")

    def _booking(self, before_session=False):
        b = Booking.objects.create(
            branch=self.branch, room=self.room, guest_name="Main Guest",
            kind=Booking.Kind.STAY, status=Booking.Status.OCCUPIED,
            start=timezone.now() - timedelta(hours=1),
            end=timezone.now() + timedelta(days=1),
        )
        if before_session:
            Booking.objects.filter(pk=b.pk).update(created_at=timezone.now() - timedelta(hours=8))
            b.refresh_from_db()
        return b

    # ---- DELETE /tills/{id}/ ------------------------------------------------

    def test_manager_deletes_untouched_session(self):
        r = self._delete(self.manager)
        self.assertEqual(r.status_code, 204, r.content)
        self.assertFalse(TillSession.objects.filter(pk=self.till.pk).exists())

    def test_closed_untouched_session_deletes(self):
        TillSession.objects.filter(pk=self.till.pk).update(closed_at=timezone.now() - timedelta(hours=1))
        r = self._delete(self.manager)
        self.assertEqual(r.status_code, 204, r.content)
        self.assertFalse(TillSession.objects.filter(pk=self.till.pk).exists())

    def test_booking_inside_window_blocks(self):
        self._booking()
        r = self._delete(self.manager)
        self.assertEqual(r.status_code, 400, r.content)
        self.assertTrue(TillSession.objects.filter(pk=self.till.pk).exists())

    def test_booking_outside_window_still_deletes(self):
        # The room sale happened before this session opened — it's untouched.
        self._booking(before_session=True)
        r = self._delete(self.manager)
        self.assertEqual(r.status_code, 204, r.content)

    def test_payment_inside_window_blocks(self):
        # The booking predates the session; its payment lands inside it.
        b = self._booking(before_session=True)
        BookingPayment.objects.create(booking=b, amount=Decimal("2000"), method="cash")
        r = self._delete(self.manager)
        self.assertEqual(r.status_code, 400, r.content)

    def test_voided_payment_inside_window_blocks(self):
        b = self._booking(before_session=True)
        BookingPayment.objects.create(
            booking=b, amount=Decimal("2000"), method="cash", voided_at=timezone.now(),
        )
        r = self._delete(self.manager)
        self.assertEqual(r.status_code, 400, r.content)

    def test_drawing_blocks(self):
        TillDrawing.objects.create(session=self.till, method="cash", amount=Decimal("500"))
        r = self._delete(self.manager)
        self.assertEqual(r.status_code, 400, r.content)

    def test_expense_blocks(self):
        Expense.objects.create(branch=self.branch, session=self.till, name="Milk", amount=Decimal("300"))
        r = self._delete(self.manager)
        self.assertEqual(r.status_code, 400, r.content)

    def test_kiosk_sale_blocks(self):
        KioskReceipt.objects.create(branch=self.branch)
        r = self._delete(self.manager)
        self.assertEqual(r.status_code, 400, r.content)

    def test_holder_cannot_delete(self):
        r = self._delete(self.holder)
        self.assertEqual(r.status_code, 403, r.content)

    def test_staff_cannot_delete(self):
        r = self._delete(self.staffer)
        self.assertEqual(r.status_code, 403, r.content)

    def test_other_branch_manager_scoped_out(self):
        r = self._delete(self.outside_mgr)
        self.assertEqual(r.status_code, 404, r.content)

    # ---- The list's `deletable` flag -----------------------------------------

    def test_deletable_flag_in_list(self):
        self.client.force_authenticate(self.manager)
        rows = {s["id"]: s for s in self.client.get("/api/bnb/tills/").json()}
        self.assertTrue(rows[self.till.pk]["deletable"])
        TillDrawing.objects.create(session=self.till, method="cash", amount=Decimal("500"))
        rows = {s["id"]: s for s in self.client.get("/api/bnb/tills/").json()}
        self.assertFalse(rows[self.till.pk]["deletable"])
