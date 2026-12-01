"""Add `Booking.client_key` — the clients-rollup key stored on the row so the
directory and `?client=` filter group/filter on an indexed column instead of
a per-row REGEXP_REPLACE + CASE expression. Backfilled from the guest fields.
"""
import re

from django.db import migrations, models


def _key(name="", phone="", email="", id_number=""):
    idn = (id_number or "").strip().lower().replace("/", "_")
    if idn:
        return f"id:{idn}"
    ph = re.sub(r"\D", "", phone or "")
    if ph:
        return f"ph:{ph}"
    em = (email or "").strip().lower().replace("/", "_")
    if em:
        return f"em:{em}"
    return f"nm:{(name or '').strip().lower().replace('/', '_')}"


def backfill(apps, schema_editor):
    Booking = apps.get_model("bnb", "Booking")
    rows = []
    for b in Booking.objects.only(
        "pk", "guest_name", "guest_phone", "guest_email", "guest_id_number"
    ).iterator(chunk_size=500):
        b.client_key = _key(b.guest_name, b.guest_phone, b.guest_email, b.guest_id_number)
        rows.append(b)
        if len(rows) >= 500:
            Booking.objects.bulk_update(rows, ["client_key"])
            rows = []
    if rows:
        Booking.objects.bulk_update(rows, ["client_key"])


class Migration(migrations.Migration):

    dependencies = [
        ("bnb", "0055_bookingpayment_payment_method_created"),
    ]

    operations = [
        migrations.AddField(
            model_name="booking",
            name="client_key",
            field=models.CharField(db_index=True, default="", editable=False, max_length=180),
            preserve_default=False,
        ),
        migrations.RunPython(backfill, migrations.RunPython.noop),
    ]
