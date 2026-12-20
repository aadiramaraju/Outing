from django.conf import settings
from django.contrib.auth.models import AbstractUser, UserManager
from django.core.exceptions import ValidationError
from django.core.validators import MinValueValidator
from django.db import models


class OutingUserManager(UserManager):
    def create_superuser(self, username, email=None, password=None, **extra_fields):
        extra_fields.setdefault("role", "admin")
        return super().create_superuser(username, email, password, **extra_fields)


class User(AbstractUser):
    class Role(models.TextChoices):
        ADMIN = "admin", "Admin"
        DRIVER = "driver", "Driver"
        EMPLOYEE = "employee", "Employee"

    role = models.CharField(max_length=12, choices=Role.choices, default=Role.EMPLOYEE, db_index=True)
    email = models.EmailField(unique=True)
    objects = OutingUserManager()

    def __str__(self):
        return self.get_full_name() or self.username


class Employee(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="employee_profile")
    employee_id = models.CharField(max_length=40, unique=True)
    department = models.CharField(max_length=100, blank=True)
    phone = models.CharField(max_length=30, blank=True)
    is_active = models.BooleanField(default=True)
    is_driver = models.BooleanField(default=False)

    def __str__(self):
        return f"{self.employee_id} â€” {self.user.get_full_name()}"


class Driver(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="driver_profile")
    license_number = models.CharField(max_length=80, unique=True, null=True, blank=True)
    phone = models.CharField(max_length=30, blank=True)
    is_active = models.BooleanField(default=True)

    def __str__(self):
        return self.user.get_full_name() or self.user.username


class Vehicle(models.Model):
    registration_number = models.CharField(max_length=24, unique=True)
    name = models.CharField(max_length=80, blank=True)
    plate_number = models.CharField(max_length=20, blank=True, default="")  # car number, e.g. TS 09 AB 1234 (optional)
    # Small JPEG as a data URL (the browser shrinks it first). Kept in the database because the
    # hosting forgets uploaded files on every deploy.
    photo = models.TextField(blank=True, default="")
    vehicle_type = models.CharField(max_length=60)
    seat_capacity = models.PositiveSmallIntegerField(validators=[MinValueValidator(1)])
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return self.name or self.registration_number

    @property
    def passenger_seats(self):
        """Seats left for passengers: seat_capacity counts the driver's seat too."""
        return max(self.seat_capacity - 1, 0)


class Outing(models.Model):
    class Status(models.TextChoices):
        DRAFT = "draft", "Draft"
        SCHEDULED = "scheduled", "Scheduled"
        ACTIVE = "active", "Active"
        COMPLETED = "completed", "Completed"
        CANCELLED = "cancelled", "Cancelled"

    name = models.CharField(max_length=160)
    date = models.DateField(db_index=True)
    destination = models.CharField(max_length=255, blank=True)
    destination_latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    destination_longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    # Employees going on this outing. Empty = not filled in yet, so anyone can be put in a car.
    attendees = models.ManyToManyField("Employee", blank=True, related_name="outings_attending")
    # Cars ticked as going on this outing, even before a captain/passengers are assigned.
    # Assignments and Outing Preview offer only these cars (plus any already assigned).
    vehicles = models.ManyToManyField("Vehicle", blank=True, related_name="outings_selected")
    departure_location = models.CharField(max_length=255, blank=True)
    departure_time = models.DateTimeField(null=True, blank=True)
    expected_return_time = models.DateTimeField(null=True, blank=True)
    description = models.TextField(blank=True)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.SCHEDULED, db_index=True)
    is_deleted = models.BooleanField(default=False, db_index=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="created_outings")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return self.name


class OutingVehicle(models.Model):
    outing = models.ForeignKey(Outing, on_delete=models.CASCADE, related_name="outing_vehicles")
    vehicle = models.ForeignKey(Vehicle, on_delete=models.PROTECT, related_name="outing_assignments")
    driver = models.ForeignKey(Driver, on_delete=models.PROTECT, related_name="trip_assignments")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["outing", "vehicle"], name="unique_vehicle_per_outing"),
            # One car per captain on an outing is checked in the API (not the database), so two captains can trade cars in one step.
        ]

    def clean(self):
        super().clean()
        if self.pk and self.passengers.count() > self.vehicle.passenger_seats:
            raise ValidationError("This vehicle already has more passengers than its free seats (the captain takes one seat).")


class PassengerAssignment(models.Model):
    class PickupStatus(models.TextChoices):
        WAITING = "waiting", "Waiting"
        PICKED_UP = "picked_up", "Picked Up"
        NOT_AVAILABLE = "not_available", "Not Available"

    outing_vehicle = models.ForeignKey(OutingVehicle, on_delete=models.CASCADE, related_name="passengers")
    employee = models.ForeignKey(Employee, on_delete=models.PROTECT, related_name="outing_assignments")
    pickup_address = models.CharField(max_length=500, blank=True)
    pickup_latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    pickup_longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    pickup_time = models.DateTimeField(null=True, blank=True)
    pickup_status = models.CharField(max_length=16, choices=PickupStatus.choices, default=PickupStatus.WAITING)
    # "I'm at the pickup point, waiting": set by the captain (for the employee to see) or by the employee (for the captain).
    captain_waiting_since = models.DateTimeField(null=True, blank=True)
    passenger_waiting_since = models.DateTimeField(null=True, blank=True)
    # Suggested pickup order worked out on the driver's phone (1 = next), with the road estimate
    # from the car's position at `route_updated_at`. Empty when there is no live route.
    route_order = models.PositiveSmallIntegerField(null=True, blank=True)
    route_eta_minutes = models.FloatField(null=True, blank=True)
    route_distance_km = models.FloatField(null=True, blank=True)
    route_updated_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["outing_vehicle", "employee"], name="unique_employee_per_vehicle_trip"),
        ]
        indexes = [models.Index(fields=["employee", "pickup_status"])]

    def clean(self):
        super().clean()
        if not self.outing_vehicle_id or not self.employee_id:
            return
        outing_id = self.outing_vehicle.outing_id
        duplicate = PassengerAssignment.objects.filter(
            outing_vehicle__outing_id=outing_id, employee_id=self.employee_id
        ).exclude(pk=self.pk)
        if duplicate.exists():
            raise ValidationError({"employee": "This employee is already assigned to a vehicle for this outing."})
        others = self.outing_vehicle.passengers.exclude(pk=self.pk).count()
        if others >= self.outing_vehicle.vehicle.passenger_seats:
            raise ValidationError({"outing_vehicle": "This vehicle has reached its passenger capacity."})


class TripTracking(models.Model):
    class Status(models.TextChoices):
        NOT_STARTED = "not_started", "Not Started"
        ACTIVE = "active", "Active"
        STOPPED = "stopped", "Stopped"

    outing_vehicle = models.OneToOneField(OutingVehicle, on_delete=models.CASCADE, related_name="tracking")
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.NOT_STARTED, db_index=True)
    started_at = models.DateTimeField(null=True, blank=True)
    stopped_at = models.DateTimeField(null=True, blank=True)
    # Why the server switched location off by itself: "parked" (no movement for an hour)
    # or "silent" (nothing received for a while). Empty when the driver did it.
    off_reason = models.CharField(max_length=12, blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)


class VehicleLatestLocation(models.Model):
    trip = models.OneToOneField(TripTracking, on_delete=models.CASCADE, related_name="latest_location")
    latitude = models.DecimalField(max_digits=9, decimal_places=6)
    longitude = models.DecimalField(max_digits=9, decimal_places=6)
    accuracy_meters = models.FloatField(validators=[MinValueValidator(0)])
    recorded_at = models.DateTimeField(db_index=True)
    received_at = models.DateTimeField(auto_now=True)
    # Where the car last really moved to, and when: GPS drift within PARKED_RADIUS_M doesn't count.
    anchor_latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    anchor_longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    moved_at = models.DateTimeField(null=True, blank=True)


class VehicleLocation(models.Model):
    trip = models.ForeignKey(TripTracking, on_delete=models.CASCADE, related_name="location_history")
    latitude = models.DecimalField(max_digits=9, decimal_places=6)
    longitude = models.DecimalField(max_digits=9, decimal_places=6)
    accuracy_meters = models.FloatField(validators=[MinValueValidator(0)])
    recorded_at = models.DateTimeField(db_index=True)

    class Meta:
        indexes = [models.Index(fields=["trip", "recorded_at"])]


class Notification(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="notifications")
    outing = models.ForeignKey(Outing, on_delete=models.CASCADE, related_name="notifications", null=True, blank=True)
    message = models.CharField(max_length=500)
    read_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]



