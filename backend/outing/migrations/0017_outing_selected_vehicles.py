# Cars ticked while creating/editing an outing are saved on the outing itself,
# so Assignments and Outing Preview can show only those cars.

from django.db import migrations, models


def copy_assigned_cars(apps, schema_editor):
    Outing = apps.get_model("outing", "Outing")
    for outing in Outing.objects.prefetch_related("outing_vehicles"):
        vehicle_ids = [row.vehicle_id for row in outing.outing_vehicles.all()]
        if vehicle_ids:
            outing.vehicles.set(vehicle_ids)


class Migration(migrations.Migration):

    dependencies = [
        ("outing", "0016_pickup_waiting_signals"),
    ]

    operations = [
        migrations.AddField(
            model_name="outing",
            name="vehicles",
            field=models.ManyToManyField(blank=True, related_name="outings_selected", to="outing.vehicle"),
        ),
        migrations.RunPython(copy_assigned_cars, migrations.RunPython.noop),
    ]
