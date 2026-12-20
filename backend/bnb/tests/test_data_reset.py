from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import (
    Booking, BookingPayment, ClientSuspension, Expense, KraCode, TillDrawing,
    TillSession, Voucher,
)

from .test_change_room import make, make_branch, make_room


class DataResetTests(APITestCase):
    """The admin's reset page — preview counts on GET, a typed confirmation
    executes the wipe on POST, scoped to one branch (or the whole chain) and
    to the checked groups only."""

    def setUp(self):
        self.branch = make_branch("Lake House", "555555")
        self.other = make_branch("Hill House", "666666")
        self.admin = make("800800", role=User.Role.ADMIN)
        self.recep = make("700700", branch=self.branch)
        self.room = make_room(self.branch, "Cabin 1", "5000")
        self.room2 = make_room(self.branch, "Cabin 2", "5000")
        self.other_room = make_room(self.other, "Cottage 1", "5000")
        self.client.force_authenticate(self.admin)

    def book(self, room=None, phone="0712345678", name="Main Guest"):
        room = room or self.room
        r = self.client.post("/api/bnb/bookings/", {
            "branch": room.branch_id, "room": room.id, "guest_name": name, "guest_phone": phone,
            "guests": 1, "kind": "reservation",
            "start": (timezone.now() + timedelta(days=10)).isoformat(),
            "end": (timezone.now() + timedelta(days=12)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def preview(self, **params):
        return self.client.get("/api/bnb/data-reset/", params)

    def reset(self, **data):
        return self.client.post("/api/bnb/data-reset/", data, format="json")

    def test_preview_counts_groups(self):
        self.book()
        Expense.objects.create(branch=self.branch, name="Bulbs", amount=100)
        r = self.preview(branch=self.branch.id)
        self.assertEqual(r.status_code, 200, r.content)
        counts = {g["key"]: g["rows"] for g in r.json()["groups"]}
        self.assertEqual(counts["stays"], 1)
        self.assertEqual(counts["expenses"], 1)
        self.assertEqual(counts["tickets"], 0)

    def test_confirm_must_match_branch_name(self):
        self.book()
        r = self.reset(branch=self.branch.id, groups=["stays"], confirm="wrong")
        self.assertEqual(r.status_code, 400)
        self.assertTrue(Booking.objects.exists())

    def test_partial_wipe_keeps_unchecked_groups(self):
        self.book()
        Expense.objects.create(branch=self.branch, name="Bulbs", amount=100)
        r = self.reset(branch=self.branch.id, groups=["expenses"], confirm="Lake House")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(Expense.objects.exists())
        self.assertTrue(Booking.objects.exists())

    def test_stays_wipe_cascades_and_unlinks(self):
        b = self.book()
        BookingPayment.objects.create(booking=b, amount=1000, method="cash")
        exp = Expense.objects.create(
            branch=self.branch, name="Payout", amount=50,
            referral=None,
        )
        session = TillSession.objects.create(branch=self.branch, opening_float=0)
        r = self.reset(branch=self.branch.id, groups=["stays"], confirm="lake house")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(Booking.objects.exists())
        self.assertFalse(BookingPayment.objects.exists())
        # Unchecked ledgers survive.
        self.assertTrue(Expense.objects.exists())
        self.assertTrue(TillSession.objects.exists())

    def test_branch_scope_leaves_other_branches(self):
        mine = self.book()
        theirs = self.book(room=self.other_room, phone="0799999999")
        self.reset(branch=self.branch.id, groups=["stays"], confirm="Lake House")
        self.assertFalse(Booking.objects.filter(pk=mine.pk).exists())
        self.assertTrue(Booking.objects.filter(pk=theirs.pk).exists())

    def test_all_branches_wipe(self):
        self.book()
        self.book(room=self.other_room, phone="0799999999")
        r = self.reset(branch="all", groups=["stays"], confirm="ALL")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(Booking.objects.exists())

    def test_one_client_wipe(self):
        mine = self.book(phone="0712345678")
        theirs = self.book(room=self.room2, phone="0722000000", name="Other Guest")
        ClientSuspension.objects.create(branch=self.branch, key=mine.client_key, reason="Noise")
        r = self.reset(
            branch=self.branch.id, client=mine.client_key,
            groups=["stays", "suspensions"], confirm="Lake House",
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(Booking.objects.filter(pk=mine.pk).exists())
        self.assertTrue(Booking.objects.filter(pk=theirs.pk).exists())
        self.assertFalse(ClientSuspension.objects.exists())

    def test_client_mode_rejects_branch_groups(self):
        self.book()
        key = Booking.objects.get().client_key
        r = self.reset(branch=self.branch.id, client=key, groups=["expenses"], confirm="Lake House")
        self.assertEqual(r.status_code, 400)

    def test_payments_only_keeps_the_stay(self):
        b = self.book()
        BookingPayment.objects.create(booking=b, amount=1000, method="cash")
        r = self.reset(branch=self.branch.id, groups=["payments"], confirm="Lake House")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(BookingPayment.objects.exists())
        self.assertTrue(Booking.objects.exists())

    def test_till_and_kra_groups(self):
        s = TillSession.objects.create(branch=self.branch, opening_float=0)
        TillDrawing.objects.create(session=s, amount=100, method="cash")
        KraCode.objects.create(branch=self.branch, kind="expense", record_id=1, code="KRA-1")
        r = self.reset(branch=self.branch.id, groups=["till", "kra"], confirm="Lake House")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(TillSession.objects.exists())
        self.assertFalse(TillDrawing.objects.exists())
        self.assertFalse(KraCode.objects.exists())

    def test_branch_staff_cannot_reset(self):
        self.client.force_authenticate(self.recep)
        self.assertEqual(self.preview(branch=self.branch.id).status_code, 403)
        self.assertEqual(
            self.reset(branch=self.branch.id, groups=["stays"], confirm="Lake House").status_code,
            403,
        )
