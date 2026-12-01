import re

from django.db import migrations, models
import django.db.models.deletion


def _client_key_of(name="", phone="", email="", id_number=""):
    """The rollup key a guest maps to — mirrors `_client_key_of` in
    bnb.serializers: ID number, then phone digits, email, name."""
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


def backfill_voucher_keys(apps, schema_editor):
    Voucher = apps.get_model("bnb", "Voucher")
    for v in Voucher.objects.select_related("booking").iterator():
        b = v.booking
        v.key = _client_key_of(b.guest_name, b.guest_phone, b.guest_email, b.guest_id_number)
        v.save(update_fields=["key"])


class Migration(migrations.Migration):

    dependencies = [
        ("bnb", "0052_alter_expense_supplier_name"),
    ]

    operations = [
        migrations.AddField(
            model_name="voucher",
            name="kind",
            field=models.CharField(
                choices=[("advance", "Advance payment"), ("credit", "Credit voucher")],
                default="credit",
                max_length=10,
            ),
        ),
        migrations.AddField(
            model_name="voucher",
            name="key",
            field=models.CharField(blank=True, db_index=True, max_length=140, verbose_name="client rollup key"),
        ),
        migrations.AddField(
            model_name="voucher",
            name="redeemed_booking",
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name="credit_vouchers_applied",
                to="bnb.booking",
            ),
        ),
        migrations.AlterField(
            model_name="bookingpayment",
            name="method",
            field=models.CharField(
                choices=[
                    ("mpesa", "M-Pesa"),
                    ("cash", "Cash"),
                    ("visa", "Visa"),
                    ("bank", "Bank transfer"),
                    ("other", "Other"),
                    ("later", "Pay later"),
                    ("voucher", "Advance credit"),
                ],
                max_length=20,
            ),
        ),
        migrations.RunPython(backfill_voucher_keys, migrations.RunPython.noop),
    ]
