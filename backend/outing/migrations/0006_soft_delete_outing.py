from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("outing", "0005_optional_pickup_coordinates")]
    operations = [
        migrations.AddField(
            model_name="outing",
            name="is_deleted",
            field=models.BooleanField(default=False, db_index=True),
        ),
    ]
