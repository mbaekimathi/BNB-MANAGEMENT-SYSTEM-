from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework.test import APITestCase

from bnb.models import Booking, BookingPayment, TillSession

from .test_change_room import make, make_branch, make_room


class PayTests(APITestCase):
    """A top-up on a live booking — money into the open till, and
    `extend_nights` buys extra nights on the same room at its nightly rate."""

    def setUp(self):
        self.branch = make_branch("East House", "222222")
        self.recep = make("500500", branch=self.branch, first="Pam")
        self.room = make_room(self.branch, "Suite 1", "5000")
        self.other = make_room(self.branch, "Suite 2", "4000")
        # Money in needs an open till — the front desk opens one first.
        self.till = TillSession.objects.create(branch=self.branch, opening_float=0, opened_by=self.recep)
        self.client.force_authenticate(self.recep)

    def book(self, start_offset_h=-1, end_offset_d=3, room=None, kind="stay", status=None):
        r = self.client.post("/api/bnb/bookings/", {
            "room": (room or self.room).id, "guest_name": "Main Guest", "guest_phone": "0712345678",
            "guests": 1, "kind": kind, **({"status": status} if status else {}),
            "start": (timezone.now() + timedelta(hours=start_offset_h)).isoformat(),
            "end": (timezone.now() + timedelta(days=end_offset_d)).isoformat(),
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Booking.objects.get(pk=r.json()["id"])

    def pay(self, booking, **data):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/pay/", data, format="json")

    def test_topup(self):
        b = self.book()
        r = self.pay(b, amount="2000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["amount"], "2000.00")
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual((pay.amount, pay.method, pay.reference), (Decimal("2000"), "cash", "Top-up"))
        self.assertNotIn("extra_nights", r.json()["applied"])

    def test_receipt_number_assigned(self):
        """Every payment gets a receipt number — echoed back in `applied`."""
        b = self.book()
        r = self.pay(b, amount="2000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.receipt_number, f"RCP-{pay.pk:04d}")
        self.assertEqual(r.json()["applied"]["receipt"], pay.receipt_number)

    def test_extend(self):
        b = self.book()
        end = b.end
        r = self.pay(b, amount="10000", method="mpesa", reference="ABC123", extend_nights=2)
        self.assertEqual(r.status_code, 200, r.content)
        applied = r.json()["applied"]
        self.assertEqual((applied["extra_nights"], applied["cost"]), (2, "10000.00"))
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=2))
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual((pay.amount, pay.method, pay.reference), (Decimal("10000"), "mpesa", "ABC123"))

    def test_extend_clash_rolls_back(self):
        b = self.book()
        # Another stay holds the room right after b's current checkout.
        self.book(start_offset_h=76, end_offset_d=6)
        r = self.pay(b, amount="10000", method="cash", extend_nights=2)
        self.assertEqual(r.status_code, 400)
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())

    def test_till_closed(self):
        b = self.book()
        self.till.closed_at = timezone.now()
        self.till.save(update_fields=["closed_at"])
        r = self.pay(b, amount="1000", method="cash")
        self.assertEqual(r.status_code, 400)
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())

    def test_guards(self):
        b = self.book()
        # Zero / negative amounts and a missing method are rejected outright.
        self.assertEqual(self.pay(b, amount="0", method="cash").status_code, 400)
        self.assertEqual(self.pay(b, amount="500").status_code, 400)
        # A day rest can't stretch by nights, and a finished stay can't pay.
        day = self.book(kind="day_rest", room=self.other)
        self.assertEqual(self.pay(day, amount="1000", method="cash", extend_nights=1).status_code, 400)
        b.status = Booking.Status.COMPLETED
        b.save(update_fields=["status"])
        self.assertEqual(self.pay(b, amount="1000", method="cash").status_code, 400)

    def test_split_payment(self):
        """A guest settling two ways at once — each leg records its own
        payment row and receipt, `applied` carries the pair."""
        b = self.book()
        r = self.pay(b, payments=[
            {"amount": "3000", "method": "mpesa", "reference": "MPX1"},
            {"amount": "2000", "method": "cash"},
        ])
        self.assertEqual(r.status_code, 200, r.content)
        applied = r.json()["applied"]
        self.assertEqual((applied["amount"], applied["method"]), ("5000.00", "mpesa"))
        self.assertEqual(len(applied["payments"]), 2)
        pays = list(BookingPayment.objects.filter(booking=b).order_by("created_at", "id"))
        self.assertEqual(len(pays), 2)
        self.assertEqual((pays[0].amount, pays[0].method, pays[0].reference), (Decimal("3000"), "mpesa", "MPX1"))
        self.assertEqual((pays[1].amount, pays[1].method, pays[1].reference), (Decimal("2000"), "cash", "Top-up"))
        self.assertNotEqual(pays[0].receipt_number, pays[1].receipt_number)

    def test_split_extension(self):
        """A split can cover bought nights too — the stay still stretches."""
        b = self.book()
        end = b.end
        r = self.pay(b, extend_nights=2, payments=[
            {"amount": "6000", "method": "mpesa", "reference": "MPX2"},
            {"amount": "4000", "method": "visa", "reference": "V123"},
        ])
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["extra_nights"], 2)
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=2))

    def test_split_guards(self):
        b = self.book()
        # Split legs replace the single method/amount — mixing them is a mistake.
        r = self.pay(b, amount="200", method="cash", payments=[
            {"amount": "100", "method": "cash"}, {"amount": "100", "method": "mpesa"},
        ])
        self.assertEqual(r.status_code, 400)
        # One leg isn't a split, and a leg can't be 'later' or carry no money.
        self.assertEqual(self.pay(b, payments=[{"amount": "100", "method": "cash"}]).status_code, 400)
        self.assertEqual(self.pay(b, payments=[
            {"amount": "100", "method": "later"}, {"amount": "100", "method": "cash"},
        ]).status_code, 400)
        self.assertEqual(self.pay(b, payments=[
            {"amount": "0", "method": "cash"}, {"amount": "100", "method": "cash"},
        ]).status_code, 400)
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())

    def test_checkin_split_payment(self):
        """Checking in a reservation collects both legs in the same call —
        the guest lands in the room and each channel gets its row."""
        b = self.book(status="reserved")
        r = self.client.post(f"/api/bnb/bookings/{b.pk}/checkin/", {
            "payments": [
                {"amount": "3000", "method": "visa", "reference": "V123"},
                {"amount": "2000", "method": "mpesa", "reference": "M123"},
            ],
        }, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["booking"]["status"], "occupied")
        applied = r.json()["applied"]
        self.assertEqual(applied["amount"], "5000.00")
        self.assertEqual([p["method"] for p in applied["payments"]], ["visa", "mpesa"])
        pays = BookingPayment.objects.filter(booking=b)
        self.assertEqual(pays.count(), 2)
        self.assertEqual({p.reference for p in pays}, {"V123", "M123"})

    def test_split_needs_open_till(self):
        b = self.book()
        self.till.closed_at = timezone.now()
        self.till.save(update_fields=["closed_at"])
        r = self.pay(b, payments=[
            {"amount": "100", "method": "cash"}, {"amount": "100", "method": "mpesa"},
        ])
        self.assertEqual(r.status_code, 400)
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())

    def checkout(self, booking):
        return self.client.post(f"/api/bnb/bookings/{booking.pk}/checkout/", {}, format="json")

    def test_checkout_with_balance_goes_on_credit(self):
        """A guest can leave without settling — the stay marks `credit`
        instead of completed so the debt stays visible."""
        b = self.book()
        r = self.checkout(b)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["status"], "credit")
        self.assertEqual(r.json()["status_label"], "Out on credit")
        b.refresh_from_db()
        self.assertEqual(b.status, Booking.Status.CREDIT)

    def test_settled_stay_checks_out_completed(self):
        b = self.book()
        bill = self.client.get(f"/api/bnb/bookings/{b.pk}/").json()["bill"]
        r = self.pay(b, amount=bill, method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        out = self.checkout(b)
        self.assertEqual(out.json()["status"], "completed")

    def test_credit_stay_settles_back_to_completed(self):
        """A guest who left on credit pays the balance later — clearing it
        flips the stay back to completed."""
        b = self.book()
        out = self.checkout(b)
        self.assertEqual(out.json()["status"], "credit")
        r = self.pay(b, amount=out.json()["balance"], method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["booking"]["status"], "completed")
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual(pay.reference, "Balance settlement")

    def test_credit_stay_part_payment_stays_on_credit(self):
        b = self.book()
        out = self.checkout(b)
        self.assertEqual(out.json()["status"], "credit")
        r = self.pay(b, amount="1000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["booking"]["status"], "credit")

    def test_credit_stay_cannot_extend(self):
        b = self.book()
        self.assertEqual(self.checkout(b).json()["status"], "credit")
        r = self.pay(b, amount="10000", method="cash", extend_nights=1)
        self.assertEqual(r.status_code, 400)
        self.assertIn("extend_nights", r.json())

    def test_late_checkout(self):
        """Hours overstayed bill as a 'Late check-out' charge row on the bill,
        settled by the same payment — which carries the charge on its first
        leg so voiding it pulls the charge back off."""
        b = self.book()
        bill_before = Decimal(self.client.get(f"/api/bnb/bookings/{b.pk}/").json()["bill"])
        r = self.pay(b, amount="500", method="cash", late_hours=2, late_charge="500")
        self.assertEqual(r.status_code, 200, r.content)
        applied = r.json()["applied"]
        self.assertEqual((applied["late_hours"], applied["late_charge"]), (2, "500.00"))
        pkg = b.extra_packages.get()
        self.assertEqual((pkg.name, pkg.amount), ("Late check-out (2h)", Decimal("500")))
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual((pay.package_id, pay.reference), (pkg.pk, "Late check-out"))
        self.assertEqual(Decimal(r.json()["booking"]["bill"]), bill_before + Decimal("500"))

    def test_late_checkout_split(self):
        """A split still links the charge to its first leg."""
        b = self.book()
        r = self.pay(b, late_hours=3, late_charge="600", payments=[
            {"amount": "400", "method": "mpesa", "reference": "MPX9"},
            {"amount": "200", "method": "cash"},
        ])
        self.assertEqual(r.status_code, 200, r.content)
        pkg = b.extra_packages.get()
        pays = list(BookingPayment.objects.filter(booking=b).order_by("created_at", "id"))
        self.assertEqual(pays[0].package_id, pkg.pk)
        self.assertIsNone(pays[1].package_id)

    def test_late_checkout_pay_later(self):
        """A pay-later marker bills the charge without moving money — the
        balance sits on the bill until it's settled."""
        b = self.book()
        bill_before = Decimal(self.client.get(f"/api/bnb/bookings/{b.pk}/").json()["bill"])
        r = self.pay(b, amount="0", method="later", late_hours=3, late_charge="300")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(Decimal(r.json()["booking"]["bill"]), bill_before + Decimal("300"))
        self.assertEqual(b.extra_packages.get().amount, Decimal("300"))
        pay = BookingPayment.objects.get(booking=b)
        self.assertEqual((pay.amount, pay.method), (Decimal("0"), "later"))

    def test_extend_from_held_balance(self):
        """An overpayment held on the booking covers extra nights — a
        'balance' marker records the stretch without money moving."""
        b = self.book(end_offset_d=2)                    # bill 15000
        r = self.pay(b, amount="20000", method="cash")   # holds 5000
        self.assertEqual(r.status_code, 200, r.content)
        end = b.end
        r = self.pay(b, amount="0", method="balance", extend_nights=1)
        self.assertEqual(r.status_code, 200, r.content)
        b.refresh_from_db()
        self.assertEqual(b.end, end + timedelta(days=1))
        pay = BookingPayment.objects.get(booking=b, method="balance")
        self.assertEqual((pay.amount, pay.extended_nights, pay.reference), (Decimal("0"), 1, "Held balance"))
        # The bill grew into the held balance — paid didn't move.
        self.assertEqual(Decimal(r.json()["booking"]["paid"]), Decimal("20000"))
        self.assertEqual(Decimal(r.json()["booking"]["balance"]), Decimal("0"))

    def test_balance_partial_leaves_rest_due(self):
        """Held balance covering only part of the stretch leaves the rest
        owing on the bill."""
        b = self.book(end_offset_d=2)                     # bill 15000
        self.pay(b, amount="16000", method="cash")        # holds 1000
        r = self.pay(b, amount="0", method="balance", extend_nights=1)   # +5000
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(Decimal(r.json()["booking"]["balance"]), Decimal("4000"))

    def test_balance_marker_needs_no_till(self):
        """Settling from the held balance moves no money — it works while
        the counter is shut."""
        b = self.book(end_offset_d=2)
        r = self.pay(b, amount="20000", method="cash")
        self.assertEqual(r.status_code, 200, r.content)
        self.till.closed_at = timezone.now()
        self.till.save(update_fields=["closed_at"])
        r = self.pay(b, amount="0", method="balance", extend_nights=1)
        self.assertEqual(r.status_code, 200, r.content)

    def test_balance_needs_held(self):
        """No overpayment on the booking — nothing to settle from."""
        b = self.book()
        r = self.pay(b, amount="0", method="balance", extend_nights=1)
        self.assertEqual(r.status_code, 400)
        self.assertIn("method", r.json())
        b.refresh_from_db()
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())
        # And the marker never carries an amount — the money was already counted.
        self.pay(b, amount="20000", method="cash")
        r = self.pay(b, amount="100", method="balance")
        self.assertEqual(r.status_code, 400)

    def test_extend_custom_charge(self):
        """A negotiated extension price — the bill repriced the nights at the
        room's rate, so the agreed figure lands as an adjustment charge row
        the payment carries."""
        b = self.book(end_offset_d=2)                    # bill 15000
        self.pay(b, amount="20000", method="cash")       # holds 5000
        bill = Decimal(self.client.get(f"/api/bnb/bookings/{b.pk}/").json()["bill"])
        r = self.pay(b, amount="0", method="balance", extend_nights=2, extend_charge="8000")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["applied"]["cost"], "8000.00")
        # The bill grew by the agreed 8000 — not the 10000 two nights imply.
        self.assertEqual(Decimal(r.json()["booking"]["bill"]), bill + Decimal("8000"))
        pkg = b.extra_packages.get()
        self.assertEqual((pkg.name, pkg.amount), ("Extension charge (2n)", Decimal("-2000")))
        pay = BookingPayment.objects.get(booking=b, method="balance")
        self.assertEqual(pay.package_id, pkg.pk)
        self.assertEqual(Decimal(r.json()["booking"]["balance"]), Decimal("3000"))

    def test_extend_custom_charge_surcharge(self):
        """A charge above the rate lands the same way — a positive adjustment."""
        b = self.book(end_offset_d=2)
        self.pay(b, amount="20000", method="cash")
        bill = Decimal(self.client.get(f"/api/bnb/bookings/{b.pk}/").json()["bill"])
        r = self.pay(b, amount="0", method="balance", extend_nights=1, extend_charge="6000")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(Decimal(r.json()["booking"]["bill"]), bill + Decimal("6000"))
        self.assertEqual(b.extra_packages.get().amount, Decimal("1000"))

    def test_extend_custom_charge_guards(self):
        """The custom charge rides an extension — alone, or stacked on a late
        check-out charge, it's a mistake."""
        b = self.book()
        r = self.pay(b, amount="1000", method="cash", extend_charge="500")
        self.assertEqual(r.status_code, 400)
        self.assertIn("extend_charge", r.json())
        r = self.pay(b, amount="1000", method="cash",
                     extend_nights=1, extend_charge="4000", late_hours=2, late_charge="100")
        self.assertEqual(r.status_code, 400)
        self.assertIn("extend_charge", r.json())
        self.assertFalse(BookingPayment.objects.filter(booking=b).exists())
        self.assertFalse(b.extra_packages.exists())

    def test_late_checkout_guards(self):
        b = self.book()
        # The charge and its hours travel together — one without the other is a mistake.
        self.assertEqual(self.pay(b, amount="100", method="cash", late_charge="100").status_code, 400)
        self.assertEqual(self.pay(b, amount="100", method="cash", late_hours=2).status_code, 400)
        self.assertFalse(b.extra_packages.exists())
        # Only an in-house stay runs late — a checked-out one can't.
        self.assertEqual(self.checkout(b).json()["status"], "credit")
        r = self.pay(b, amount="100", method="cash", late_hours=2, late_charge="100")
        self.assertEqual(r.status_code, 400)
        self.assertIn("late_hours", r.json())
