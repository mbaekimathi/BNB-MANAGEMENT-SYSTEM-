"""Add `Referral.note` — a free-text desk note recorded on a referral when
it's captured, e.g. how the voucher or payout was agreed at the desk."""
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('bnb', '0057_bookingpayment_note'),
    ]

    operations = [
        migrations.AddField(
            model_name='referral',
            name='note',
            field=models.CharField(blank=True, max_length=200),
        ),
    ]
