from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from bnb.models import Booking, BookingPayment, CreditTransfer, TillSession, Voucher

from .test_change_room import make, make_branch, make_room


class CheckoutTests(APITestCase):
    """Checkout settles the advance held — an early departure reprices the
    bill to the nights slept, so money paid ahead refunds or stays with the
    house by `settle`."""

    def setUp(self):
        self.branch = make_branch("South House", "333333")
        self.recep = make("600600", branch=self.branch, first="Cleo")
        self.room = make_room(self.branch, "Suite 9", "5000")
        # Money in or out needs an open till — the front desk opens one first.
        self.till = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        self.client.force_authenticate(self.recep)

    def book(self, start_offset_h=-1, end_offset_d=3, room=None, kind="stay",
             name="Main Guest", phone="0712345678"):
        r = self.client.post("/api/bnb/bookings/", {
            "room": (room or self.room).id, "guest_name": name, "guest_phone": phone,
            "guests": 1, "kind": kind,
            "start": (timezone.now() + timedelta(hours=start_offset_h)).isoformat(),
            "end": (timezone.now() + timedelta(days=end_offset_d)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def pay(self, booking, **data):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/pay/", data, format="json")

    def checkout(self, booking, **data):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/checkout/", data, format="json")

    def get(self, booking):
        return self.client.get(f"/api/bnb/bookings/{booking.pk}/").json()

    def test_full_payment_settles_the_stay(self):
        """Paid the whole booked stay — the bill's settled outright: nothing
        owed and nothing held, however far into the span the night is."""
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        j = self.get(b)
        self.assertEqual(Decimal(j["earned"]), Decimal("20000"))
        self.assertEqual(Decimal(j["held"]), Decimal("0"))
        self.assertEqual(Decimal(j["due"]), Decimal("0"))

    def test_due_owes_the_booked_bill(self):
        """A guest who paid nothing owes the booked bill as written — it
        doesn't grow night by night, and a stay past checkout still stands
        on that same figure until the desk extends it."""
        b = self.book()
        j = self.get(b)
        self.assertEqual(Decimal(j["earned"]), Decimal("20000"))
        self.assertEqual(Decimal(j["due"]), Decimal("20000"))
        self.assertEqual(Decimal(j["held"]), Decimal("0"))

    def test_early_checkout_refund(self):
        """Leaving after one of four nights — 'refund' hands the three held
        nights back and reprices the stay to the night slept."""
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        r = self.checkout(b, settle="refund", method="mpesa")
        self.assertEqual(r.status_code, 200, r.content)
        j = r.json()
        self.assertEqual(j["status"], "completed")
        self.assertEqual(Decimal(j["bill"]), Decimal("5000"))
        self.assertEqual(Decimal(j["paid"]), Decimal("5000"))
        self.assertEqual(Decimal(j["held"]), Decimal("0"))
        pay = BookingPayment.objects.get(booking=b, amount__lt=0)
        self.assertEqual((pay.amount, pay.method, pay.reference), (Decimal("-15000"), "mpesa", "Early checkout refund"))
        b.refresh_from_db()
        self.assertIsNotNone(b.actual_end)
        self.assertEqual(b.end, b.actual_end)

    def test_early_checkout_keep(self):
        """'keep' — the house holds the advance as client credit: the stay
        reprices to the nights slept and the unearned remainder lands on the
        client's rollup key as an 'advance' voucher. Nothing moves through
        the till."""
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        r = self.checkout(b, settle="keep")
        self.assertEqual(r.status_code, 200, r.content)
        j = r.json()
        self.assertEqual(j["status"], "completed")
        # One of four nights slept — the stay repriced; the rest stays on the
        # ledger as the held advance the voucher now carries.
        self.assertEqual(Decimal(j["bill"]), Decimal("5000"))
        self.assertEqual(Decimal(j["held"]), Decimal("15000"))
        self.assertFalse(BookingPayment.objects.filter(booking=b, amount__lt=0).exists())
        b.refresh_from_db()
        self.assertIsNotNone(b.actual_end)
        self.assertEqual(b.end, b.actual_end)
        voucher = Voucher.objects.get(booking=b)
        self.assertEqual(voucher.kind, Voucher.Kind.ADVANCE)
        self.assertEqual(voucher.amount, Decimal("15000"))
        self.assertEqual(voucher.key, "ph:254712345678")
        self.assertIsNone(voucher.redeemed_at)

    def test_kept_credit_redeems_on_next_booking(self):
        """The held advance finds the client at their next stay — the
        credit lookup totals it and redeem-credit settles it onto the new
        bill as a 'voucher' payment."""
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        self.assertEqual(self.checkout(b, settle="keep").status_code, 200)
        # The lookup answers with the client's credit before their next stay.
        r = self.client.get("/api/bnb/bookings/client-credit/?key=ph:254712345678")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(Decimal(r.json()["total"]), Decimal("15000"))
        self.assertEqual(len(r.json()["vouchers"]), 1)
        # A fresh stay under the same phone redeems the credit.
        b2 = self.book()
        r = self.client.post(f"/api/bnb/bookings/{b2.pk}/redeem-credit/")
        self.assertEqual(r.status_code, 200, r.content)
        j = r.json()
        self.assertEqual(Decimal(j["applied"]["amount"]), Decimal("15000"))
        pay = BookingPayment.objects.get(booking=b2)
        self.assertEqual((pay.method, pay.amount), ("voucher", Decimal("15000")))
        voucher = Voucher.objects.get(booking=b)
        voucher.refresh_from_db()
        self.assertIsNotNone(voucher.redeemed_at)
        self.assertEqual(voucher.redeemed_booking_id, b2.pk)
        # Spent — the lookup comes back empty.
        r = self.client.get("/api/bnb/bookings/client-credit/?key=ph:254712345678")
        self.assertEqual(Decimal(r.json()["total"]), Decimal("0"))

    def test_redeem_credit_without_credit_400s(self):
        b = self.book()
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/redeem-credit/")
        self.assertEqual(r.status_code, 400)
        self.assertFalse(BookingPayment.objects.filter(booking=b, method="voucher").exists())

    def test_credit_shows_on_clients_rollup(self):
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        self.assertEqual(self.checkout(b, settle="keep").status_code, 200)
        r = self.client.get("/api/bnb/bookings/clients/")
        self.assertEqual(r.status_code, 200, r.content)
        row = next(c for c in r.json()["clients"] if c["key"] == "ph:254712345678")
        self.assertEqual(Decimal(row["credit"]), Decimal("15000"))

    def transfer_offer(self):
        """A stay paid ahead with its held advance offered to another client."""
        other = make_room(self.branch, "Suite 10", "3000")
        self.book(room=other, name="Other Client", phone="0799887766")
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        return b

    def test_checkout_transfer_parks_an_offer(self):
        """'transfer' doesn't check out — the held advance is offered to the
        other client and the stay stays in house while it waits."""
        b = self.transfer_offer()
        r = self.checkout(b, settle="transfer", transfer="ph:254799887766")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["status"], "occupied")
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)
        self.assertFalse(Voucher.objects.filter(booking=b).exists())
        offer = CreditTransfer.objects.get(booking=b)
        self.assertEqual(offer.status, "pending")
        self.assertEqual((offer.from_key, offer.to_key), ("ph:254712345678", "ph:254799887766"))
        self.assertEqual((offer.from_name, offer.to_name), ("Main Guest", "Other Client"))
        self.assertEqual(offer.amount, Decimal("15000"))

    def test_transfer_accept_checks_out_and_recharges(self):
        """Accepting finishes the giver's checkout — the stay reprices to the
        nights slept and the held advance lands as a voucher on the receiver's
        rollup key."""
        b = self.transfer_offer()
        self.assertEqual(self.checkout(b, settle="transfer", transfer="ph:254799887766").status_code, 200)
        offer = CreditTransfer.objects.get(booking=b)
        r = self.client.post(f"/api/bnb/credit-transfers/{offer.pk}/accept/")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["request"]["status"], "accepted")
        self.assertEqual(Decimal(r.json()["moved"]), Decimal("15000"))
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.COMPLETED)
        self.assertIsNotNone(b.actual_end)
        voucher = Voucher.objects.get(booking=b)
        self.assertEqual(voucher.kind, Voucher.Kind.ADVANCE)
        self.assertEqual(voucher.amount, Decimal("15000"))
        self.assertEqual(voucher.key, "ph:254799887766")
        self.assertEqual(voucher.guest_name, "Other Client")
        # The receiver's credit lookup finds it; the giver's own key holds none.
        r = self.client.get("/api/bnb/bookings/client-credit/?key=ph:254799887766")
        self.assertEqual(Decimal(r.json()["total"]), Decimal("15000"))
        r = self.client.get("/api/bnb/bookings/client-credit/?key=ph:254712345678")
        self.assertEqual(Decimal(r.json()["total"]), Decimal("0"))

    def test_transfer_decline_leaves_everything(self):
        """Declining moves nothing — the giver stays in house, their advance
        stays held, and no voucher exists."""
        b = self.transfer_offer()
        self.assertEqual(self.checkout(b, settle="transfer", transfer="ph:254799887766").status_code, 200)
        offer = CreditTransfer.objects.get(booking=b)
        r = self.client.post(f"/api/bnb/credit-transfers/{offer.pk}/decline/")
        self.assertEqual(r.status_code, 200, r.content)
        offer.refresh_from_db()
        self.assertEqual(offer.status, "declined")
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)
        self.assertFalse(Voucher.objects.filter(booking=b).exists())
        r = self.client.get("/api/bnb/bookings/client-credit/?key=ph:254799887766")
        self.assertEqual(Decimal(r.json()["total"]), Decimal("0"))

    def test_transfer_cancel_withdraws_the_offer(self):
        b = self.transfer_offer()
        self.assertEqual(self.checkout(b, settle="transfer", transfer="ph:254799887766").status_code, 200)
        offer = CreditTransfer.objects.get(booking=b)
        r = self.client.post(f"/api/bnb/credit-transfers/{offer.pk}/cancel/")
        self.assertEqual(r.status_code, 200, r.content)
        offer.refresh_from_db()
        self.assertEqual(offer.status, "cancelled")
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)
        # A fresh offer can be sent afterwards.
        r = self.checkout(b, settle="transfer", transfer="ph:254799887766")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(CreditTransfer.objects.filter(booking=b, status="pending").exists())

    def test_second_transfer_offer_400s(self):
        b = self.transfer_offer()
        self.assertEqual(self.checkout(b, settle="transfer", transfer="ph:254799887766").status_code, 200)
        r = self.checkout(b, settle="transfer", transfer="ph:254799887766")
        self.assertEqual(r.status_code, 400)
        self.assertEqual(CreditTransfer.objects.filter(booking=b, status="pending").count(), 1)

    def test_transfer_decided_twice_400s(self):
        b = self.transfer_offer()
        self.assertEqual(self.checkout(b, settle="transfer", transfer="ph:254799887766").status_code, 200)
        offer = CreditTransfer.objects.get(booking=b)
        self.assertEqual(self.client.post(f"/api/bnb/credit-transfers/{offer.pk}/decline/").status_code, 200)
        r = self.client.post(f"/api/bnb/credit-transfers/{offer.pk}/accept/")
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)

    def test_transfer_list_filters_by_receiver(self):
        b = self.transfer_offer()
        self.assertEqual(self.checkout(b, settle="transfer", transfer="ph:254799887766").status_code, 200)
        r = self.client.get("/api/bnb/credit-transfers/?status=pending&to=ph:254799887766")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual([x["booking"] for x in r.json()], [b.pk])
        r = self.client.get("/api/bnb/credit-transfers/?status=pending&to=ph:254712345678")
        self.assertEqual(r.json(), [])

    def test_transfer_needs_target(self):
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        r = self.checkout(b, settle="transfer")
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)
        self.assertFalse(Voucher.objects.filter(booking=b).exists())

    def test_transfer_unknown_client_400s(self):
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        r = self.checkout(b, settle="transfer", transfer="ph:254700000000")
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)

    def test_transfer_to_self_400s(self):
        """Moving the advance onto the guest's own key is just 'keep'."""
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        r = self.checkout(b, settle="transfer", transfer="ph:254712345678")
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)

    def test_refund_needs_method(self):
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        r = self.checkout(b, settle="refund")
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)

    def test_refund_needs_open_till(self):
        b = self.book()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        self.till.closed_at = timezone.now()
        self.till.save(update_fields=["closed_at"])
        r = self.checkout(b, settle="refund", method="cash")
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.OCCUPIED)

    def test_early_checkout_owing_goes_on_credit(self):
        """Leaving early having paid less than the nights slept — only the
        slept nights are owed; the unused booked nights aren't debt."""
        b = self.book(start_offset_h=-26, end_offset_d=2)
        self.assertEqual(self.pay(b, amount="5000", method="cash").status_code, 200)
        r = self.checkout(b)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["status"], "credit")
        b.refresh_from_db()
        # 26h in = 2 nights slept of a 4-night booking — the stay repriced to 2.
        self.assertEqual(Decimal(self.get(b)["bill"]), Decimal("10000"))
        self.assertEqual(Decimal(self.get(b)["balance"]), Decimal("5000"))

    def test_out_on_credit_flags_the_next_checkin_lookup(self):
        """A client who left owing is flagged on the rollup-key lookup — the
        client-credit call a check-in makes reports the balance still due,
        and settling the stay clears the flag."""
        b = self.book(start_offset_h=-26, end_offset_d=2)
        self.assertEqual(self.pay(b, amount="5000", method="cash").status_code, 200)
        self.assertEqual(self.checkout(b).status_code, 200)
        r = self.client.get("/api/bnb/bookings/client-credit/?key=ph:254712345678")
        self.assertEqual(r.status_code, 200, r.content)
        j = r.json()
        # 26h in = 2 nights slept of a 4-night booking — 5000 of 10000 paid.
        self.assertEqual(Decimal(j["owed"]), Decimal("5000"))
        self.assertEqual([o["id"] for o in j["owing"]], [b.pk])
        self.assertEqual(Decimal(j["owing"][0]["balance"]), Decimal("5000"))
        self.assertEqual(j["owing"][0]["room"], "Suite 9")
        self.assertEqual(Decimal(j["total"]), Decimal("0"))
        # Settling the balance flips the stay completed — the flag clears.
        self.assertEqual(self.pay(b, amount="5000", method="cash").status_code, 200)
        r = self.client.get("/api/bnb/bookings/client-credit/?key=ph:254712345678")
        j = r.json()
        self.assertEqual(Decimal(j["owed"]), Decimal("0"))
        self.assertEqual(j["owing"], [])

    def test_late_checkout_bills_booked_nights_only(self):
        """A stay that ran past checkout without being allowed to proceed
        bills only its booked span — the overrun night never lands on the
        account; `actual_end` just records when the guest left."""
        b = self.book(start_offset_h=-26, end_offset_d=-1)  # booked span ended yesterday
        r = self.checkout(b)
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertIsNotNone(b.actual_end)
        j = self.get(b)
        # The one-night booking closes at its booked charge — no overrun added.
        self.assertEqual(Decimal(j["bill"]), Decimal("5000"))
        self.assertEqual(j["status"], "credit")

    def test_overdue_stay_keeps_its_bill_on_checkout_day(self):
        """While occupied past checkout the account stands still — earned and
        due hold at the booked span instead of accruing nights on their own."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        Booking.objects.filter(pk=b.pk).update(end=timezone.now() - timedelta(hours=20))
        b.refresh_from_db()
        j = self.get(b)
        # 2 booked nights, almost a day overdue — nothing extra accrued.
        self.assertEqual(Decimal(j["earned"]), Decimal("10000"))
        self.assertEqual(Decimal(j["bill"]), Decimal("10000"))
        self.assertEqual(Decimal(j["due"]), Decimal("10000"))
        self.assertEqual(j["nights"], 2)

    def test_reserved_booking_cannot_check_out(self):
        """A reservation that never started isn't checked out — it's cancelled."""
        b = self.book(start_offset_h=24, end_offset_d=4, kind="reservation")
        r = self.checkout(b)
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.RESERVED)

    def proceed(self, booking, **data):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/proceed/", data, format="json")

    def test_proceed_spends_advance(self):
        """Past checkout with money still held — 'proceed' stretches the stay
        to the next checkout boundary; the nights slept past checkout bill at
        the agreed rate and no money moves."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        now = timezone.now()
        Booking.objects.filter(pk=b.pk).update(
            start=now - timedelta(hours=50), end=now - timedelta(hours=2), rate=Decimal("4000"))
        b.refresh_from_db()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        end = b.end
        # 2 booked nights @4000 earned — the overrun isn't on the account
        # yet, so the settled 20000 holds 12000 ahead.
        j = self.get(b)
        self.assertEqual(Decimal(j["held"]), Decimal("12000"))
        r = self.proceed(b)
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=1))
        self.assertGreater(b.end, timezone.now())
        # The overrun night bills at the agreed 4000 inside the booked span.
        j = self.get(b)
        self.assertEqual(Decimal(j["earned"]), Decimal("12000"))
        self.assertEqual(Decimal(j["held"]), Decimal("8000"))
        self.assertEqual(BookingPayment.objects.filter(booking=b).count(), 1)

    def test_proceed_covers_multiple_owed_nights(self):
        """Two nights past checkout — the advance stretches the stay over
        both of them and out to the next boundary."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        now = timezone.now()
        Booking.objects.filter(pk=b.pk).update(
            start=now - timedelta(hours=50), end=now - timedelta(hours=26), rate=Decimal("4000"))
        b.refresh_from_db()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        end = b.end
        r = self.proceed(b)
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=2))
        self.assertGreater(b.end, timezone.now())
        j = self.get(b)
        # 1 booked + 2 extended = 3 nights @4000 all paid from the advance.
        self.assertEqual(Decimal(j["earned"]), Decimal("12000"))
        self.assertEqual(Decimal(j["held"]), Decimal("8000"))

    def test_proceed_needs_advance(self):
        """No money held — the guest pays or leaves; proceeding doesn't
        stretch the stay."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        Booking.objects.filter(pk=b.pk).update(end=timezone.now() - timedelta(hours=2))
        b.refresh_from_db()
        end = b.end
        r = self.proceed(b)
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.end, end)

    def test_proceed_short_advance_stays_overdue(self):
        """The advance can't cover the overrun nights already slept —
        reaching the next boundary is out of reach, so the stay doesn't
        stretch."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        now = timezone.now()
        Booking.objects.filter(pk=b.pk).update(
            start=now - timedelta(hours=50), end=now - timedelta(hours=26), rate=Decimal("4000"))
        b.refresh_from_db()
        # 3 nights elapsed @4000 = 12000 repriced — 11000 doesn't reach it.
        self.assertEqual(self.pay(b, amount="11000", method="cash").status_code, 200)
        end = b.end
        r = self.proceed(b)
        self.assertEqual(r.status_code, 400)
        b.refresh_from_db()
        self.assertEqual(b.end, end)

    def test_proceed_on_credit_keeps_guest_in_house(self):
        """Nothing held — `credit` still stretches the stay to the next
        checkout boundary; the nights bill on the guest's account instead
        of refusing outright."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        Booking.objects.filter(pk=b.pk).update(end=timezone.now() - timedelta(hours=2))
        b.refresh_from_db()
        end = b.end
        r = self.proceed(b, credit=True)
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=1))
        self.assertGreater(b.end, timezone.now())
        j = self.get(b)
        # Stretching a night pulls the overrun into the booked span — the
        # widened span bills 4 nights @5000, all of it still owed on the
        # account.
        self.assertEqual(Decimal(j["earned"]), Decimal("20000"))
        self.assertEqual(Decimal(j["due"]), Decimal("20000"))
        self.assertEqual(j["status"], "occupied")

    def test_proceed_on_credit_covers_short_advance(self):
        """An advance that can't reach the next boundary — `credit`
        stretches the stay anyway and the shortfall sits as due."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        now = timezone.now()
        Booking.objects.filter(pk=b.pk).update(
            start=now - timedelta(hours=50), end=now - timedelta(hours=26), rate=Decimal("4000"))
        b.refresh_from_db()
        self.assertEqual(self.pay(b, amount="11000", method="cash").status_code, 200)
        end = b.end
        r = self.proceed(b, credit=True)
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=2))
        j = self.get(b)
        # 1 booked + 2 stretched nights @4000 earned — 11000 settled.
        self.assertEqual(Decimal(j["earned"]), Decimal("12000"))
        self.assertEqual(Decimal(j["due"]), Decimal("1000"))
        self.assertEqual(Decimal(j["held"]), Decimal("0"))

    def test_proceed_blocked_by_next_booking(self):
        """The room is spoken for after checkout — staying on isn't possible."""
        b = self.book(start_offset_h=-50, end_offset_d=0)
        Booking.objects.filter(pk=b.pk).update(end=timezone.now() - timedelta(hours=2))
        b.refresh_from_db()
        self.assertEqual(self.pay(b, amount="20000", method="cash").status_code, 200)
        self.book(start_offset_h=20, end_offset_d=3)
        r = self.proceed(b)
        self.assertEqual(r.status_code, 400)

    def test_proceed_only_for_occupied_stays(self):
        b = self.book(start_offset_h=24, end_offset_d=4, kind="reservation")
        r = self.proceed(b)
        self.assertEqual(r.status_code, 400)
