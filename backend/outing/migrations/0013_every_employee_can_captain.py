from django.db import migrations


def every_employee_can_captain(apps, schema_editor):
    """Captain is now a job on a car, not a kind of account: every employee gets captain access
    and signs in as an employee. Captain-only accounts without an employee profile are left alone."""
    Employee = apps.get_model("outing", "Employee")
    Driver = apps.get_model("outing", "Driver")
    for employee in Employee.objects.select_related("user"):
        user = employee.user
        driver = Driver.objects.filter(user=user).first()
        if driver is None:
            Driver.objects.create(user=user, phone=employee.phone, is_active=employee.is_active)
        if not employee.is_driver:
            employee.is_driver = True
            employee.save(update_fields=["is_driver"])
        if user.role == "driver":
            user.role = "employee"
            user.save(update_fields=["role"])


class Migration(migrations.Migration):
    dependencies = [("outing", "0012_outing_attendees")]
    operations = [migrations.RunPython(every_employee_can_captain, migrations.RunPython.noop)]
