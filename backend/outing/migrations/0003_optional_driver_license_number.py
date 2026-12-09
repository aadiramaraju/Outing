from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("outing", "0002_alter_user_managers"),
    ]

    operations = [
        migrations.AlterField(
            model_name="driver",
            name="license_number",
            field=models.CharField(blank=True, max_length=80, null=True, unique=True),
        ),
    ]
