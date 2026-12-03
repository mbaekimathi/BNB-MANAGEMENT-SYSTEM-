from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Booking, BranchSettings, TillSession

from .test_change_room import make, make_branch, make_room


class ListedPricesOnlyTests(APITestCase):
    """The branch's 'listed prices only' billing switch — on, an agreed desk
    rate is ignored and every billed night prices at the room's card; off
    (default), the agreed rate prices the booking's nights."""

    def setUp(self):
        self.branch = make_branch("North House", "333333")
        self.manager = make("600600", role=User.Role.BRANCH_MANAGER, branch=self.branch, first="Nora")
        self.room = make_room(self.branch, "Room 9", "5000")
        TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.manager)
        self.client.force_authenticate(self.manager)

    def book(self, rate=None, end_d=2):
        payload = {
            "room": self.room.id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": (timezone.now() - timedelta(hours=1)).isoformat(),
            "end": (timezone.now() + timedelta(days=end_d)).isoformat(),
        }
        if rate is not None:
            payload["rate"] = rate
        r = self.client.post("/api/bnb/bookings/", payload, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def set_listed_only(self, on):
        settings, _ = BranchSettings.objects.get_or_create(branch=self.branch)
        settings.listed_prices_only = on
        settings.save(update_fields=["listed_prices_only"])

    def test_agreed_rate_bills_when_off(self):
        """Default off — the settled rate prices every billed night."""
        b = self.book(rate="4000")  # 3 nights
        self.assertFalse(b.listed_only)
        self.assertEqual(b.bill_total, Decimal("12000"))
        self.assertEqual(b.nightly_rate, Decimal("4000"))

    def test_listed_only_ignores_agreed_rate(self):
        """On — the room's card prices the nights; the stored rate stays but
        billing and the payload's effective rate ignore it."""
        self.set_listed_only(True)
        b = self.book(rate="4000")
        self.assertTrue(b.listed_only)
        self.assertEqual(b.bill_total, Decimal("15000"))  # 3 nights × the 5000 card
        self.assertEqual(b.nightly_rate, Decimal("5000"))
        r = self.client.get(f"/api/bnb/bookings/{b.pk}/")
        self.assertEqual(Decimal(r.json()["nightly"]), Decimal("5000"))
        self.assertTrue(r.json()["listed_only"])

    def test_switch_reads_at_bill_time(self):
        """The switch reprices live — flipping it re-bills the same stay."""
        b = self.book(rate="4000")
        self.set_listed_only(True)
        self.assertEqual(Booking.objects.get(pk=b.pk).bill_total, Decimal("15000"))
        self.set_listed_only(False)
        self.assertEqual(Booking.objects.get(pk=b.pk).bill_total, Decimal("12000"))

    def test_rollups_bill_listed_when_on(self):
        """The accounts and clients rollups drop the agreed rate in SQL too."""
        self.set_listed_only(True)
        self.book(rate="4000")
        rows = {r["room"]: r for r in self.client.get("/api/bnb/bookings/accounts/").json()}
        self.assertEqual(Decimal(str(rows[self.room.pk]["billed"])), Decimal("15000"))
        clients = self.client.get("/api/bnb/bookings/clients/").json()["clients"]
        self.assertEqual(Decimal(str(clients[0]["billed"])), Decimal("15000"))

    def test_setting_saves_over_profile_api(self):
        """The branch manager flips the switch from Branch settings."""
        r = self.client.patch("/api/bnb/my-branch/", {"listed_prices_only": True}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(r.json()["listed_prices_only"])
        self.assertTrue(BranchSettings.objects.get(branch=self.branch).listed_prices_only)
