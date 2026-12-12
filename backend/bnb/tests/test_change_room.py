from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Booking, BookingPayment, Branch, BranchSettings, Room, TillSession, Voucher


def make(code, role=User.Role.BRANCH_RECEPTIONIST, branch=None, first="Test"):
    return User.objects.create_user(
        code=code, password="pass-12345", first_name=first, last_name=code, email=f"{code}@x.test",
        phone="0700000000", role=role, status=User.Status.ACTIVE, branch=branch,
    )


def make_branch(name, code):
    branch = Branch(name=name, phone="0700000000", email=f"{code}@b.test", location="Nairobi", code=code)
    branch.set_password("pass-12345")
    branch.save()
    return branch


def make_room(branch, name, price="5000"):
    return Room.objects.create(branch=branch, name=name, room_type=Room.Type.TWIN, price=price)


class ChangeRoomTests(APITestCase):
    """A live stay moving to another room — only the unused nights reprice:
    credit = nights left × old rate, cost = nights left × new rate."""

    def setUp(self):
        self.branch = make_branch("West House", "111111")
        self.recep = make("400400", branch=self.branch, first="Rea")
        self.old = make_room(self.branch, "Cottage 1", "5000")
        self.cheap = make_room(self.branch, "Cottage 2", "3000")
        self.same = make_room(self.branch, "Cottage 3", "5000")
        self.dear = make_room(self.branch, "Cottage 4", "7000")
        self.dear2 = make_room(self.branch, "Cottage 5", "7000")
        # Money in or out needs an open till — the front desk opens one first.
        TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        self.client.force_authenticate(self.recep)

    def book(self, start_offset_h=-1, end_offset_d=3, room=None, kind="stay"):
        r = self.client.post("/api/bnb/bookings/", {
            "room": (room or self.old).id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": kind,
            "start": (timezone.now() + timedelta(hours=start_offset_h)).isoformat(),
            "end": (timezone.now() + timedelta(days=end_offset_d)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def move(self, booking, room, option, **extra):
        return self.client.post(
            f"/api/bnb/bookings/{booking.pk}/change-room/",
            {"room": room.id, "option": option, **extra}, format="json",
        )

    def test_switch_same_rate(self):
        # Started an hour ago, ends in 3 days — 3 of the 4 nights are unused.
        b = self.book()
        r = self.move(b, self.same, "switch")
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.room_id, self.same.id)
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())

    def test_downgrade_refund(self):
        # credit 3×5000 − cost 3×3000 = 6000 back to the guest.
        b = self.book()
        r = self.move(b, self.cheap, "refund", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["refund"], "6000.00")
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.amount, Decimal("-6000"))
        b.refresh_from_db()
        self.assertEqual(b.room_id, self.cheap.id)

    def test_downgrade_extend(self):
        # The 6000 balance buys 6000/3000 = 2 extra nights; checkout moves out.
        b = self.book()
        end = b.end
        r = self.move(b, self.cheap, "extend")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["extra_nights"], 2)
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=2))

    def test_downgrade_voucher(self):
        b = self.book()
        r = self.move(b, self.cheap, "voucher")
        self.assertEqual(r.status_code, 200, r.content)
        v = Voucher.objects.get(booking=b)
        self.assertEqual(v.amount, Decimal("6000"))
        self.assertEqual(v.code, r.json()["applied"]["voucher_code"])
        self.assertTrue(v.code.startswith("VC-"))

    def test_downgrade_keep(self):
        # No refund — the 6000 difference stays on the booking as credit;
        # no payment row, no voucher, same checkout.
        b = self.book()
        r = self.move(b, self.cheap, "keep")
        self.assertEqual(r.status_code, 200, r.content)
        applied = r.json()["applied"]
        self.assertEqual((applied["option"], applied["leftover"]), ("keep", "6000.00"))
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())
        self.assertFalse(Voucher.objects.filter(booking=b).exists())
        b.refresh_from_db()
        self.assertEqual(b.room_id, self.cheap.id)

    def test_slept_nights_stay_on_the_old_rate(self):
        # Only the unused nights reprice — the bill reads the slept night at
        # the old room's rate plus the kept nights at the new one, so 'keep'
        # leaves exactly the priced difference as held credit, nothing more.
        b = self.book()
        self.client.post(f"/api/bnb/bookings/{b.pk}/pay/", {"amount": "20000", "method": "cash"}, format="json")
        r = self.move(b, self.cheap, "keep")
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        # 4 booked nights: 1 slept at 5000, 3 left at 3000 — bill 14000.
        self.assertEqual(b.bill_total, Decimal("14000"))
        self.assertEqual(b.held_total, Decimal("6000"))

    def test_vouchered_money_cant_release_twice(self):
        # The voucher already carried its 6000 slice off the booking — a
        # later checkout releases only the advance that's left.
        b = self.book()
        self.client.post(f"/api/bnb/bookings/{b.pk}/pay/", {"amount": "20000", "method": "cash"}, format="json")
        r = self.move(b, self.cheap, "voucher")
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        # held = 20000 settled − 14000 bill − 6000 vouchered — nothing held.
        self.assertEqual(b.held_total, Decimal("0"))
        out = self.client.post(f"/api/bnb/bookings/{b.pk}/checkout/", {"settle": "keep"}, format="json")
        self.assertEqual(out.status_code, 200, out.content)
        # One night slept at the old rate reprices the bill to 5000 — the
        # advance voucher takes the remaining 9000, so the client leaves with
        # 6000 + 9000 = 15000 of their 20000, no double count.
        v = Voucher.objects.get(booking=b, kind=Voucher.Kind.ADVANCE)
        self.assertEqual(v.amount, Decimal("9000"))

    def test_upgrade_topup(self):
        # cost 3×7000 − credit 3×5000 = 6000 collected.
        b = self.book()
        r = self.move(b, self.dear, "topup", method="mpesa", reference="QWE123")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["topup"], "6000.00")
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual((pay.amount, pay.method, pay.reference), (Decimal("6000"), "mpesa", "QWE123"))

    def test_upgrade_topup_custom_amount(self):
        # The desk collected only 2500 of the 6000 shortfall — the rest stays
        # owing on the bill — then 8000, the extra held as advance credit.
        b = self.book()
        r = self.move(b, self.dear, "topup", method="cash", amount="2500")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["topup"], "2500.00")
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.amount, Decimal("2500"))
        b2 = self.book(room=self.old)
        r2 = self.move(b2, self.dear2, "topup", method="cash", amount="8000")
        self.assertEqual(r2.status_code, 200, r2.content)
        self.assertEqual(r2.json()["applied"]["topup"], "8000.00")
        self.assertEqual(BookingPayment.objects.get(booking=b2).amount, Decimal("8000"))

    def test_upgrade_topup_zero_collects_later(self):
        # amount 0 moves the room now and leaves the whole shortfall on the
        # bill — no payment row, and no method needed.
        b = self.book()
        r = self.move(b, self.dear, "topup", amount="0")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertNotIn("topup", r.json()["applied"])
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())
        b.refresh_from_db()
        self.assertEqual(b.room_id, self.dear.id)

    def test_amount_only_on_topup(self):
        b = self.book()
        self.assertEqual(self.move(b, self.cheap, "refund", method="cash", amount="100").status_code, 400)
        self.assertEqual(self.move(b, self.dear, "shorten", amount="100").status_code, 400)
        self.assertEqual(self.move(b, self.dear, "topup", method="cash", amount="-100").status_code, 400)

    def test_agreed_rate_overrides_card(self):
        # Cottage 4 lists at 7000 — the desk agreed 6000; the difference
        # reprices off it and the booking carries the rate going forward.
        b = self.book()
        r = self.move(b, self.dear, "topup", method="cash", rate="6000")
        self.assertEqual(r.status_code, 200, r.content)
        applied = r.json()["applied"]
        self.assertEqual((applied["cost"], applied["topup"]), ("18000.00", "3000.00"))
        b.refresh_from_db()
        self.assertEqual(b.rate, Decimal("6000"))

    def test_agreed_rate_flips_the_direction(self):
        # The dear room at an agreed 3000 comes in cheaper than the credit —
        # the downgrade options apply and a voucher takes the spare 6000.
        b = self.book()
        r = self.move(b, self.dear, "voucher", rate="3000")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["voucher_amount"], "6000.00")

    def test_agreed_rate_guards(self):
        b = self.book()
        # Zero isn't a rate.
        self.assertEqual(self.move(b, self.dear, "topup", method="cash", rate="0").status_code, 400)
        # A listed-prices-only branch can't take an override.
        settings, _ = BranchSettings.objects.get_or_create(branch=self.branch)
        settings.listed_prices_only = True
        settings.save(update_fields=["listed_prices_only"])
        self.assertEqual(self.move(b, self.dear, "topup", method="cash", rate="6000").status_code, 400)

    def test_upgrade_shorten(self):
        # 15000 credit covers 2 of 3 nights at 7000 — checkout pulls in a day,
        # the 1000 shortfall of a third night stays as credit.
        b = self.book()
        end = b.end
        r = self.move(b, self.dear, "shorten")
        self.assertEqual(r.status_code, 200, r.content)
        applied = r.json()["applied"]
        self.assertEqual((applied["kept_nights"], applied["leftover"]), (2, "1000.00"))
        b.refresh_from_db()
        self.assertEqual(b.end, end - timedelta(days=1))

    def test_upgrade_split(self):
        # Keep 2 of 3 nights at 7000 = 14000 against the 15000 credit — no
        # top-up needed and the 1000 stays as credit. Keeping all 3 costs
        # 21000, a 6000 top-up.
        b = self.book()
        r = self.move(b, self.dear, "split", nights=2, method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["leftover"], "1000.00")
        b2 = self.book(room=self.old)
        r2 = self.move(b2, self.dear2, "split", nights=3, method="cash")
        self.assertEqual(r2.status_code, 200, r2.content)
        self.assertEqual(r2.json()["applied"]["topup"], "6000.00")

    def test_wrong_option_for_direction(self):
        b = self.book()
        self.assertEqual(self.move(b, self.cheap, "topup").status_code, 400)
        self.assertEqual(self.move(b, self.dear, "refund").status_code, 400)
        self.assertEqual(self.move(b, self.dear, "keep").status_code, 400)
        self.assertEqual(self.move(b, self.same, "refund").status_code, 400)
        self.assertEqual(self.move(b, self.same, "keep").status_code, 400)

    def test_todays_night_still_moves(self):
        # Last in-progress day of a 4-night stay — elapsed nights ceil to the
        # whole span, but tonight is still unused: the guest sleeps it in the
        # new room, so it reprices (credit 1×5000, cost 1×3000 → 2000 back).
        end = timezone.localtime() + timedelta(days=1)
        end = end.replace(hour=11, minute=0, second=0, microsecond=0)
        r = self.client.post("/api/bnb/bookings/", {
            "room": self.old.id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": "stay",
            "start": (end - timedelta(days=4)).isoformat(), "end": end.isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        b = Booking.objects.get(pk=r.json()["id"])
        resp = self.move(b, self.cheap, "refund", method="cash")
        self.assertEqual(resp.status_code, 200, resp.content)
        applied = resp.json()["applied"]
        self.assertEqual((applied["nights_left"], applied["refund"]), (1, "2000.00"))

    def test_guards(self):
        b = self.book()
        # Same room, missing method on a money option, and a taken room all fail.
        self.assertEqual(self.move(b, self.old, "switch").status_code, 400)
        self.assertEqual(self.move(b, self.cheap, "refund").status_code, 400)
        self.book(room=self.cheap)  # a second live stay already holds the cheap room
        self.assertEqual(self.move(b, self.cheap, "refund", method="cash").status_code, 400)
        # A completed booking can't move.
        b.status = Booking.Status.COMPLETED
        b.save(update_fields=["status"])
        self.assertEqual(self.move(b, self.cheap, "refund", method="cash").status_code, 400)
