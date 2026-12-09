from django.db import migrations, models


def migrate_existing_drivers(apps, schema_editor):
    Employee = apps.get_model("outing", "Employee")
    Driver = apps.get_model("outing", "Driver")
    User = apps.get_model("outing", "User")

    for driver in Driver.objects.select_related("user").all().iterator():
        employee = Employee.objects.filter(user_id=driver.user_id).first()
        if employee is None:
            employee_id = f"DRIVER-{driver.pk}"
            while Employee.objects.filter(employee_id=employee_id).exists():
                employee_id += "X"
            employee = Employee.objects.create(
                user_id=driver.user_id,
                employee_id=employee_id,
                phone=driver.phone,
                is_driver=True,
            )
        elif not employee.is_driver:
            employee.is_driver = True
            employee.save(update_fields=["is_driver"])
        User.objects.filter(pk=driver.user_id).update(role="driver")


class Migration(migrations.Migration):
    dependencies = [
        ("outing", "0003_optional_driver_license_number"),
    ]

    operations = [
        migrations.AddField(
            model_name="employee",
            name="is_driver",
            field=models.BooleanField(default=False),
        ),
        migrations.RunPython(migrate_existing_drivers, migrations.RunPython.noop),
    ]
