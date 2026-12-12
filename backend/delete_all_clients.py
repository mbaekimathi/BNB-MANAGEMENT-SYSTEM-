"""Deletes every client and their transactions across the whole database.

Clients are a rollup over bookings — there is no client table — so this
wipes every branch's bookings together with every record that hangs off
them: companions, extra-package sales, payments (and their correction
log), referral vouchers, credit vouchers, credit transfers, client
suspensions and clear requests. It also removes the referral-commission
payout expenses and the KRA codes keyed to deleted payments/deposits.

What stays (deliberately):
- Configuration — branches, rooms, photos, package catalogue, suppliers,
  settings, employees/users.
- Branch operations — till sessions + drawings, ordinary expenses, stock
  purchases, kiosk sales/purchases/items, tickets, room activities.
  Tickets that pointed at a deleted booking keep their record with the
  booking link cleared (SET_NULL); KRA codes on expenses, stock buys and
  till drawings stay on file.

Run from backend/:

    .venv/Scripts/python.exe delete_all_clients.py            # dry run
    .venv/Scripts/python.exe delete_all_clients.py --confirm
"""
import os
import sys

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

import django

django.setup()

from django.db import transaction

from bnb.models import (
    Booking, BookingGuest, BookingPackage, BookingPayment,
    BookingPaymentCorrection, ClientClearRequest, ClientSuspension,
    CreditTransfer, Expense, KraCode, Referral, Ticket, Voucher,
)


def main():
    confirm = "--confirm" in sys.argv

    payment_ids = list(BookingPayment.objects.values_list("id", flat=True))
    booking_ids = list(Booking.objects.values_list("id", flat=True))

    steps = [
        # Order matters: KRA codes and payout expenses key off rows the
        # later steps delete, so they must go first.
        ("KRA codes (payment/deposit)", KraCode.objects.filter(
            kind__in=[KraCode.Kind.PAYMENT, KraCode.Kind.DEPOSIT],
            record_id__in=payment_ids + booking_ids)),
        ("referral-payout expenses", Expense.objects.filter(referral__isnull=False)),
        ("payment corrections", BookingPaymentCorrection.objects.all()),
        ("booking payments", BookingPayment.objects.all()),
        ("booking packages", BookingPackage.objects.all()),
        ("booking guests", BookingGuest.objects.all()),
        ("referrals", Referral.objects.all()),
        ("vouchers", Voucher.objects.all()),
        ("credit transfers", CreditTransfer.objects.all()),
        ("bookings", Booking.objects.all()),
        ("client suspensions", ClientSuspension.objects.all()),
        ("client clear requests", ClientClearRequest.objects.all()),
    ]

    clients = Booking.objects.values("client_key").distinct().count()
    print(f"Clients (distinct rollup keys): {clients}\n")

    for label, qs in steps:
        print(f"  {qs.count():>6} {label}")

    unlinked_tickets = Ticket.objects.filter(booking__isnull=False).count()
    print(f"\nKept but relinked to nothing:")
    print(f"  {unlinked_tickets:>6} tickets lose their booking link")

    if not confirm:
        print("\nDry run — nothing deleted. Re-run with --confirm to apply.")
        return

    with transaction.atomic():
        for label, qs in steps:
            n, _ = qs.delete()
            print(f"  deleted {n:>6} rows incl. cascades — {label}")

    print("\nDone — all clients and their transactions removed from the database.")


if __name__ == "__main__":
    main()
