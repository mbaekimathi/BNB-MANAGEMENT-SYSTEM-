# Booking branch lists order by -start with no status bound (client directory,
# recent history) and till bucketing ranges on created_at inside a branch —
# both filesort/scan without dedicated indexes. KRA code lists order by
# -updated_at per branch the same way.
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('bnb', '0076_referral_auto_payout_backfill'),
    ]

    operations = [
        migrations.AddIndex(
            model_name='booking',
            index=models.Index(fields=['branch', '-start'], name='booking_branch_start'),
        ),
        migrations.AddIndex(
            model_name='booking',
            index=models.Index(fields=['branch', 'created_at'], name='booking_branch_created'),
        ),
        migrations.AddIndex(
            model_name='kracode',
            index=models.Index(fields=['branch', '-updated_at'], name='kracode_branch_updated'),
        ),
    ]
