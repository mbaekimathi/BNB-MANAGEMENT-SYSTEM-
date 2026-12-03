"""Deletes every client and their transactions for one branch only.

Clients are a rollup over bookings — there is no client table — so this
wipes the branch's bookings together with every record that hangs off
them: companions, extra-package sales, payments (and their correction
log), referral vouchers, credit vouchers and client suspensions.

What stays (deliberately):
- Configuration — the branch itself, rooms, photos, package catalogue,
  suppliers, settings, employees.
- Branch operations — till sessions + drawings, expenses, stock
  purchases, kiosk sales/purchases/items, tickets, room activities.
  Tickets that pointed at a deleted booking keep their record with the
  booking link cleared (SET_NULL); expense rows that recorded a referral
  commission payout keep the money-out record with the referral cleared.

Run from backend/:

    .venv/Scripts/python.exe delete_branch_clients.py            # dry run on "kapok"
    .venv/Scripts/python.exe delete_branch_clients.py "Kapok"    # dry run, exact name
    .venv/Scripts/python.exe delete_branch_clients.py kapok --confirm
"""
import os
import sys

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

import django

django.setup()

from django.db import transaction

from bnb.models import (
    Booking, BookingGuest, BookingPackage, BookingPayment,
    BookingPaymentCorrection, Branch, ClientSuspension, Expense,
    Referral, Ticket, Voucher,
)


def plan(branch):
    """The querysets this run will delete, in deletion order."""
    return [
        ("payment corrections", BookingPaymentCorrection.objects.filter(
            payment__booking__branch=branch)),
        ("booking payments", BookingPayment.objects.filter(booking__branch=branch)),
        ("booking packages", BookingPackage.objects.filter(booking__branch=branch)),
        ("booking guests", BookingGuest.objects.filter(booking__branch=branch)),
        ("referrals", Referral.objects.filter(branch=branch)),
        ("vouchers", Voucher.objects.filter(branch=branch)),
        ("bookings", Booking.objects.filter(branch=branch)),
        ("client suspensions", ClientSuspension.objects.filter(branch=branch)),
    ]


def main():
    args = [a for a in sys.argv[1:] if a != "--confirm"]
    confirm = "--confirm" in sys.argv
    name = args[0] if args else "kapok"

    branch = Branch.objects.filter(name__iexact=name).first()
    if branch is None:
        print(f"No branch named {name!r}. Branches on file:")
        for b in Branch.objects.all():
            print(f"  - {b.name} (code {b.code})")
        sys.exit(1)

    clients = (Booking.objects.filter(branch=branch)
               .values("client_key").distinct().count())
    print(f"Branch: {branch.name} (code {branch.code})")
    print(f"Clients (distinct rollup keys): {clients}\n")

    steps = plan(branch)
    for label, qs in steps:
        print(f"  {qs.count():>6} {label}")

    # Records that survive but lose a link to the deleted data.
    unlinked_tickets = Ticket.objects.filter(
        branch=branch, booking__isnull=False).count()
    unlinked_expenses = Expense.objects.filter(
        branch=branch, referral__isnull=False).count()
    print(f"\nKept but relinked to nothing:")
    print(f"  {unlinked_tickets:>6} tickets lose their booking link")
    print(f"  {unlinked_expenses:>6} expenses lose their referral link")

    if not confirm:
        print("\nDry run — nothing deleted. Re-run with --confirm to apply.")
        return

    with transaction.atomic():
        for label, qs in steps:
            n, _ = qs.delete()
            print(f"  deleted {n:>6} rows incl. cascades — {label}")

    print(f"\nDone — all clients and their transactions removed from {branch.name}.")


if __name__ == "__main__":
    main()
