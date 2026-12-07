# Referrals that predate the auto_payout flag (0050) defaulted it off, so their
# matured commission never settles itself — every referral made since opts in,
# so the old rows opt in too.
from django.db import migrations


def backfill_auto_payout(apps, schema_editor):
    Referral = apps.get_model("bnb", "Referral")
    Referral.objects.filter(auto_payout=False).update(auto_payout=True)


class Migration(migrations.Migration):

    dependencies = [
        ('bnb', '0075_branchsettings_withdrawal_as_cash_and_more'),
    ]

    operations = [
        migrations.RunPython(backfill_auto_payout, migrations.RunPython.noop),
    ]
