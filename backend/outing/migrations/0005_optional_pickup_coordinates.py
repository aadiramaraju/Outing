from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("outing", "0004_employee_driver_flag")]
    operations = [
        migrations.AlterField(
            model_name="passengerassignment",
            name="pickup_latitude",
            field=models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True),
        ),
        migrations.AlterField(
            model_name="passengerassignment",
            name="pickup_longitude",
            field=models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True),
        ),
    ]
