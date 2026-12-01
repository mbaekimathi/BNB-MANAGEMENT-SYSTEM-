"""Add `BookingPayment.note` — a free-text desk note recorded on a payment
row, so the desk can annotate how or why the money moved without overloading
the transaction reference."""
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('bnb', '0056_booking_client_key'),
    ]

    operations = [
        migrations.AddField(
            model_name='bookingpayment',
            name='note',
            field=models.CharField(blank=True, max_length=200),
        ),
    ]
