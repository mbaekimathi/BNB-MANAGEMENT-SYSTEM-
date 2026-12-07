from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Booking, ClientClearRequest, ClientSuspension, Voucher

from .test_change_room import make, make_branch, make_room


class ClientPortalTests(APITestCase):
    """The client portal's profile edits and suspension — guest details live on
    the bookings, so edits fan out to every row under the same rollup key, and a
    suspension blocks new bookings until it's lifted."""

    def setUp(self):
        self.branch = make_branch("Lake House", "555555")
        self.recep = make("700700", branch=self.branch, first="Sam")
        self.room = make_room(self.branch, "Cabin 1", "5000")
        self.client.force_authenticate(self.recep)

    def book(self, name="Main Guest", phone="0712345678", **extra):
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": name, "guest_phone": phone,
            "guests": 1, "kind": "reservation",
            "start": (timezone.now() + timedelta(days=10)).isoformat(),
            "end": (timezone.now() + timedelta(days=12)).isoformat(),
            **extra,
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def patch(self, key, **data):
        return self.client.patch(f"/api/bnb/clients/{key}/", data, format="json")

    def test_profile_edit_fans_out(self):
        a = self.book()
        # A second booking under the same key (same phone) — both must update.
        a.end += timedelta(days=10)
        a.start += timedelta(days=10)
        a.save()
        b = self.book()
        key = "ph:254712345678"
        r = self.patch(key, guest_name="Jane Muthoni", guest_nationality="Kenyan", guest_notes="VIP")
        self.assertEqual(r.status_code, 200, r.content)
        for bk in (a, b):
            bk.refresh_from_db()
            self.assertEqual((bk.guest_name, bk.guest_nationality, bk.guest_notes), ("Jane Muthoni", "Kenyan", "VIP"))

    def test_profile_edit_moves_key(self):
        self.book()
        r = self.patch("ph:254712345678", guest_phone="0722000000")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["key"], "ph:254722000000")
        self.assertEqual(Booking.objects.get().guest_phone, "+254722000000")
        # The old key no longer matches anyone.
        self.assertEqual(self.patch("ph:254712345678", guest_name="X").status_code, 404)

    def test_suspend_blocks_new_bookings(self):
        self.book()
        r = self.patch("ph:254712345678", status="suspended", reason="Damaged room last stay")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(r.json()["suspended"])
        self.assertTrue(ClientSuspension.objects.filter(key="ph:254712345678").exists())
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Same Person", "guest_phone": "0712345678",
            "guests": 1, "kind": "reservation",
            "start": (timezone.now() + timedelta(days=14)).isoformat(),
            "end": (timezone.now() + timedelta(days=15)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 400)

    def test_reinstate_allows_bookings(self):
        self.book()
        self.patch("ph:254712345678", status="suspended", reason="Noise complaints")
        r = self.patch("ph:254712345678", status="active")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(r.json()["suspended"])
        self.assertFalse(ClientSuspension.objects.exists())
        self.book(
            start=(timezone.now() + timedelta(days=20)).isoformat(),
            end=(timezone.now() + timedelta(days=22)).isoformat(),
        )

    def test_suspension_follows_key_change(self):
        self.book()
        self.patch("ph:254712345678", status="suspended")
        # Editing the phone moves the client — the hold must move with them.
        r = self.patch("ph:254712345678", guest_phone="0733000000")
        self.assertEqual(r.json()["key"], "ph:254733000000")
        self.assertTrue(r.json()["suspended"])
        self.assertTrue(ClientSuspension.objects.filter(key="ph:254733000000").exists())
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": "Same Person", "guest_phone": "0733000000",
            "guests": 1, "kind": "reservation",
            "start": (timezone.now() + timedelta(days=14)).isoformat(),
            "end": (timezone.now() + timedelta(days=15)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 400)

    def test_vouchers_follow_key_change(self):
        """House-held credit is keyed like the rollup — an edit that moves the
        client to a new key must move their outstanding vouchers too."""
        b = self.book()
        voucher = Voucher.objects.create(
            branch=self.branch, booking=b, key="ph:254712345678",
            kind=Voucher.Kind.ADVANCE, amount="3000",
            guest_name=b.guest_name, guest_phone=b.guest_phone,
        )
        r = self.patch("ph:254712345678", guest_phone="0744000000")
        self.assertEqual(r.json()["key"], "ph:254744000000")
        voucher.refresh_from_db()
        self.assertEqual(voucher.key, "ph:254744000000")
        # The credit lookup finds it under the new key, not the old.
        r = self.client.get("/api/bnb/bookings/client-credit/?key=ph:254744000000")
        self.assertEqual(Decimal(r.json()["total"]), Decimal("3000"))
        r = self.client.get("/api/bnb/bookings/client-credit/?key=ph:254712345678")
        self.assertEqual(Decimal(r.json()["total"]), Decimal("0"))

    def test_rollup_marks_suspended_clients(self):
        self.book()
        r = self.client.get("/api/bnb/bookings/clients/")
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.json()["clients"][0]["suspended"])
        self.patch("ph:254712345678", status="suspended")
        r = self.client.get("/api/bnb/bookings/clients/")
        self.assertTrue(r.json()["clients"][0]["suspended"])

    def test_rollup_scope_all_lists_every_branch(self):
        """?scope=all widens a manager's directory to every client in the
        system — guests of other houses included — naming the branches they
        used and where they're in house right now."""
        self.book()  # ph:254712345678 at the manager's branch
        other = make_branch("Coast House", "666666")
        coast = Booking.objects.create(
            branch=other, room=make_room(other, "Banda 1", "4000"),
            guest_name="Coast Guest", kind=Booking.Kind.STAY,
            status=Booking.Status.OCCUPIED,
            start=timezone.now() - timedelta(days=1),
            end=timezone.now() + timedelta(days=2),
        )
        mgr = make("800800", role=User.Role.BRANCH_MANAGER, branch=self.branch, first="Mgr")
        self.client.force_authenticate(mgr)
        # The default directory still holds only the branch's own clients.
        r = self.client.get("/api/bnb/bookings/clients/")
        self.assertEqual([c["key"] for c in r.json()["clients"]], ["ph:254712345678"])
        r = self.client.get("/api/bnb/bookings/clients/?scope=all")
        by_key = {c["key"]: c for c in r.json()["clients"]}
        self.assertEqual(set(by_key), {"ph:254712345678", "nm:coast guest"})
        self.assertTrue(by_key["nm:coast guest"]["in_house"])
        self.assertEqual(by_key["nm:coast guest"]["in_house_at"], "Coast House")
        self.assertEqual(by_key["nm:coast guest"]["branches"], ["Coast House"])
        # The portal ledger widens for the manager too — but only reads; a
        # write on another branch's stay still can't reach it.
        r = self.client.get("/api/bnb/bookings/?client=nm:coast guest")
        self.assertEqual(r.json(), [])
        r = self.client.get("/api/bnb/bookings/?client=nm:coast guest&scope=all")
        self.assertEqual([b["id"] for b in r.json()], [coast.pk])
        r = self.client.post(f"/api/bnb/bookings/{coast.pk}/checkout/?scope=all", {}, format="json")
        self.assertEqual(r.status_code, 404)
        # Receptionists don't get the wide view — their scope=all is ignored.
        self.client.force_authenticate(self.recep)
        r = self.client.get("/api/bnb/bookings/clients/?scope=all")
        self.assertEqual([c["key"] for c in r.json()["clients"]], ["ph:254712345678"])


class ClientClearTests(APITestCase):
    """Clearing a client's history — the desk files a request with a reason,
    the admin approves or declines; an approval erases every booking and
    transaction under the rollup key and the guest's details live on as the
    request's snapshot, so the client keeps a bare profile in the directory."""

    KEY = "ph:254712345678"

    def setUp(self):
        self.branch = make_branch("Lake House", "555555")
        self.other = make_branch("Coast House", "666666")
        self.recep = make("700700", branch=self.branch, first="Sam")
        self.admin = make("900900", role=User.Role.ADMIN, first="Ada")
        self.room = make_room(self.branch, "Cabin 1", "5000")
        self.client.force_authenticate(self.recep)

    def book(self, name="Main Guest", phone="0712345678", **extra):
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.room.id, "guest_name": name, "guest_phone": phone,
            "guests": 1, "kind": "reservation",
            "start": (timezone.now() + timedelta(days=10)).isoformat(),
            "end": (timezone.now() + timedelta(days=12)).isoformat(),
            **extra,
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def request_clear(self, reason="Guest asked for a data reset"):
        return self.client.post(f"/api/bnb/clients/{self.KEY}/clear/", {"reason": reason}, format="json")

    def test_request_needs_a_reason(self):
        self.book()
        self.assertEqual(self.request_clear("").status_code, 400)
        self.assertFalse(ClientClearRequest.objects.exists())

    def test_percent_encoded_path_key_still_matches(self):
        """Every rollup key carries ':', which the app percent-encodes —
        `ph%3A254…`. A host that forwards the request path without decoding it
        hands the view the raw encoded text, which used to 404 'No client
        matches that link' even though the stays exist. (The test client
        unquotes once, so %253A lands %3A in PATH_INFO — the undecoded form.)"""
        self.book()
        r = self.client.post(
            "/api/bnb/clients/ph%253A254712345678/clear/", {"reason": "Reset"}, format="json"
        )
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(ClientClearRequest.objects.get().key, self.KEY)
        # Profile edits travel the same path key — they must match too.
        r = self.client.patch("/api/bnb/clients/ph%253A254712345678/", {"guest_name": "Renamed"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)

    def test_request_flags_the_rollup_row(self):
        self.book()
        r = self.request_clear()
        self.assertEqual(r.status_code, 201, r.content)
        req = ClientClearRequest.objects.get()
        self.assertEqual(
            (req.status, req.key, req.guest_name, req.guest_phone, req.requested_by),
            ("pending", self.KEY, "Main Guest", "+254712345678", self.recep),
        )
        r = self.client.get("/api/bnb/bookings/clients/")
        row = r.json()["clients"][0]
        self.assertTrue(row["clear_pending"])
        self.assertFalse(row["cleared"])
        # No second request while one waits on the admin.
        self.assertEqual(self.request_clear().status_code, 400)

    def test_approve_wipes_history_keeps_details(self):
        b = self.book()
        Voucher.objects.create(
            branch=self.branch, booking=b, key=self.KEY, kind=Voucher.Kind.ADVANCE,
            amount="3000", guest_name=b.guest_name, guest_phone=b.guest_phone,
        )
        # A same-key booking at another branch isn't this branch's history.
        foreign = Booking.objects.create(
            branch=self.other, room=make_room(self.other, "Banda 1", "4000"),
            guest_name="Main Guest", guest_phone="+254712345678",
            kind=Booking.Kind.STAY, status=Booking.Status.COMPLETED,
            start=timezone.now() - timedelta(days=5), end=timezone.now() - timedelta(days=3),
        )
        self.request_clear()
        req = ClientClearRequest.objects.get()
        self.client.force_authenticate(self.admin)
        r = self.client.get("/api/bnb/client-clear-requests/?status=pending")
        self.assertEqual([x["id"] for x in r.json()], [req.pk])
        r = self.client.post(f"/api/bnb/client-clear-requests/{req.pk}/approve/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["request"]["status"], "approved")
        # The branch's bookings and their cascades are gone; the other
        # branch's same-key stay is untouched.
        self.assertFalse(Booking.objects.filter(branch=self.branch, client_key=self.KEY).exists())
        self.assertFalse(Voucher.objects.filter(branch=self.branch).exists())
        self.assertTrue(Booking.objects.filter(pk=foreign.pk).exists())
        # The desk sees the cleared client on the snapshot — details, no history.
        self.client.force_authenticate(self.recep)
        rows = self.client.get("/api/bnb/bookings/clients/").json()["clients"]
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertTrue(row["cleared"])
        self.assertEqual((row["name"], row["phone"], row["bookings"]), ("Main Guest", "+254712345678", 0))
        self.assertIsNone(row["last_visit"])

    def test_decline_keeps_the_history(self):
        self.book()
        self.request_clear()
        req = ClientClearRequest.objects.get()
        self.client.force_authenticate(self.admin)
        r = self.client.post(f"/api/bnb/client-clear-requests/{req.pk}/decline/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["request"]["status"], "declined")
        self.assertTrue(Booking.objects.filter(client_key=self.KEY).exists())
        # Decided once — a second decision can't re-open it.
        r = self.client.post(f"/api/bnb/client-clear-requests/{req.pk}/approve/", {}, format="json")
        self.assertEqual(r.status_code, 400, r.content)

    def test_the_branch_manager_decides_own_branch(self):
        """The approval popup lands on the branch's manager — they decide
        requests at their own house; another branch's stays out of reach, and
        the desk can't approve the request it filed."""
        self.book()
        self.request_clear()
        req = ClientClearRequest.objects.get()
        r = self.client.post(f"/api/bnb/client-clear-requests/{req.pk}/approve/", {}, format="json")
        self.assertEqual(r.status_code, 403, r.content)
        outsider = make("810810", role=User.Role.BRANCH_MANAGER, branch=self.other, first="Out")
        self.client.force_authenticate(outsider)
        self.assertEqual(
            self.client.post(f"/api/bnb/client-clear-requests/{req.pk}/approve/", {}, format="json").status_code,
            403,
        )
        self.assertTrue(Booking.objects.filter(client_key=self.KEY).exists())
        mgr = make("800800", role=User.Role.BRANCH_MANAGER, branch=self.branch, first="Mgr")
        self.client.force_authenticate(mgr)
        r = self.client.post(f"/api/bnb/client-clear-requests/{req.pk}/approve/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(Booking.objects.filter(client_key=self.KEY).exists())

    def test_cancel_withdraws_the_request(self):
        """The desk takes back a pending request — the rollup flag lifts, the
        stays are untouched, and a fresh request can be filed afterwards."""
        self.book()
        self.request_clear()
        r = self.client.delete(f"/api/bnb/clients/{self.KEY}/clear/")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["status"], "cancelled")
        req = ClientClearRequest.objects.get()
        self.assertEqual((req.status, req.decided_by), ("cancelled", self.recep))
        self.assertTrue(Booking.objects.filter(client_key=self.KEY).exists())
        row = self.client.get("/api/bnb/bookings/clients/").json()["clients"][0]
        self.assertFalse(row["clear_pending"])
        # A cancelled request no longer blocks a new one.
        self.assertEqual(self.request_clear().status_code, 201)

    def test_cancel_needs_a_pending_request_at_own_branch(self):
        self.book()
        self.assertEqual(self.client.delete(f"/api/bnb/clients/{self.KEY}/clear/").status_code, 404)
        self.request_clear()
        # Another branch's desk can't touch this house's request.
        self.client.force_authenticate(make("820820", branch=self.other, first="Out"))
        self.assertEqual(self.client.delete(f"/api/bnb/clients/{self.KEY}/clear/").status_code, 404)
        self.assertEqual(ClientClearRequest.objects.get().status, "pending")

    def test_reclearing_a_cleared_client_says_so(self):
        """A second reset on an already-wiped client used to read 'No client
        matches that link' — misleading when the wipe already ran. It now says
        the history was already cleared."""
        self.book()
        self.request_clear()
        req = ClientClearRequest.objects.get()
        self.client.force_authenticate(self.admin)
        self.client.post(f"/api/bnb/client-clear-requests/{req.pk}/approve/", {}, format="json")
        self.client.force_authenticate(self.recep)
        r = self.request_clear()
        self.assertEqual(r.status_code, 400)
        self.assertIn("already cleared", r.json()["detail"])

    def test_foreign_branch_client_isnt_resettable(self):
        """The chain-wide guest history shows other houses' clients — a reset
        from the wrong branch names the real problem instead of 'no client
        matches that link'."""
        self.book()
        self.client.force_authenticate(make("830830", branch=self.other, first="Out"))
        r = self.request_clear()
        self.assertEqual(r.status_code, 404)
        self.assertIn("other branches", r.json()["detail"])

    def test_admin_files_the_request_under_the_stays_branch(self):
        """The admin isn't branch-allocated — filing used to bounce with
        'Your account isn't allocated to a branch yet.' The request lands on
        the branch holding the client's latest stay instead."""
        self.book()
        self.client.force_authenticate(self.admin)
        r = self.request_clear()
        self.assertEqual(r.status_code, 201, r.content)
        req = ClientClearRequest.objects.get()
        self.assertEqual(req.branch, self.branch)
        # ...and the admin's own approval still runs the wipe.
        r = self.client.post(f"/api/bnb/client-clear-requests/{req.pk}/approve/", {}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(Booking.objects.filter(client_key=self.KEY).exists())
