from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("bnb", "0070_credittransfer_and_more"),
    ]

    operations = [
        migrations.AddField(
            model_name="clientclearrequest",
            name="cleared_branches",
            field=models.JSONField(blank=True, default=list),
        ),
    ]
