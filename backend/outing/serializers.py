from django.contrib.auth import get_user_model
from django.db.models import Q
from django.db import transaction
from datetime import timedelta
from django.utils import timezone
import uuid
from rest_framework import serializers
from rest_framework_simplejwt.tokens import RefreshToken

from .models import (
    Driver, Employee, Outing, OutingVehicle, PassengerAssignment, Vehicle,
    TripTracking,
)

User = get_user_model()


class LoginSerializer(serializers.Serializer):
    identifier = serializers.CharField()

    def validate(self, attrs):
        identifier = attrs.get("identifier", "").strip()
        user = User.objects.filter(
            Q(username__iexact=identifier) | Q(email__iexact=identifier)
        ).first()
        if user is None:
            employee = Employee.objects.select_related("user").filter(employee_id__iexact=identifier).first()
            user = employee.user if employee else None
        if user is None or not user.is_active:
            raise serializers.ValidationError({"detail": "Invalid employee ID or email."})
        if user.role == "employee":
            profile = getattr(user, "employee_profile", None)
            if profile is None or not profile.is_active:
                raise serializers.ValidationError({"detail": "Invalid employee ID or email."})
        if user.role == "driver":
            profile = getattr(user, "driver_profile", None)
            if profile is None or not profile.is_active:
                raise serializers.ValidationError({"detail": "Invalid employee ID or email."})
        refresh = self.get_token(user)
        return {
            "refresh": str(refresh),
            "access": str(refresh.access_token),
            "user": {
                "id": user.pk,
                "name": user.get_full_name() or user.username,
                "email": user.email,
                "role": user.role,
            },
        }

    @classmethod
    def get_token(cls, user):
        token = RefreshToken.for_user(user)
        token["role"] = user.role
        token["name"] = user.get_full_name() or user.username
        return token


class LogoutSerializer(serializers.Serializer):
    refresh = serializers.CharField()


class EmployeeSerializer(serializers.ModelSerializer):
    username = serializers.CharField(source="user.username", read_only=True)
    email = serializers.EmailField(source="user.email")
    first_name = serializers.CharField(source="user.first_name", required=False, allow_blank=True)
    last_name = serializers.CharField(source="user.last_name", required=False, allow_blank=True)
    # Ticked = this person also gets the admin panel.
    is_admin = serializers.BooleanField(required=False)

    class Meta:
        model = Employee
        fields = ("id", "employee_id", "department", "phone", "is_active", "username", "email",
                  "first_name", "last_name", "is_driver", "is_admin")
        read_only_fields = ("username",)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["is_admin"] = instance.user.role == User.Role.ADMIN
        return data

    def validate(self, attrs):
        attrs = super().validate(attrs)
        removing = self.instance and self.instance.user.role == User.Role.ADMIN and attrs.get("is_admin") is False
        if removing:
            request = self.context.get("request")
            if request and request.user.pk == self.instance.user_id:
                raise serializers.ValidationError({"is_admin": "You can't remove your own admin access."})
            if not User.objects.filter(role=User.Role.ADMIN, is_active=True).exclude(pk=self.instance.user_id).exists():
                raise serializers.ValidationError({"is_admin": "At least one admin is needed. Make someone else an admin first."})
        return attrs

    @staticmethod
    def _role(is_admin, is_driver):
        # Captain is a job on a car, not a kind of account: everyone signs in as an employee (or admin).
        return User.Role.ADMIN if is_admin else User.Role.EMPLOYEE

    def validate_employee_id(self, value):
        qs = User.objects.filter(username__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.user_id)
        if qs.exists():
            raise serializers.ValidationError("This employee ID conflicts with an existing username.")
        return value

    def validate_username(self, value):
        qs = User.objects.filter(username__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.user_id)
        if qs.exists():
            raise serializers.ValidationError("This username is already in use.")
        return value

    def validate_email(self, value):
        qs = User.objects.filter(email__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.user_id)
        if qs.exists():
            raise serializers.ValidationError("This email is already in use.")
        return value

    @transaction.atomic
    def create(self, validated_data):
        user_data = validated_data.pop("user")
        is_admin = validated_data.pop("is_admin", False)
        validated_data["is_driver"] = True  # every employee can be made captain of a car
        user = User(**user_data, username=validated_data["employee_id"], role=self._role(is_admin, True))
        user.set_unusable_password()
        user.save()
        employee = Employee.objects.create(user=user, **validated_data)
        Driver.objects.create(user=user, phone=employee.phone, is_active=employee.is_active)
        return employee

    @transaction.atomic
    def update(self, instance, validated_data):
        user_data = validated_data.pop("user", {})
        is_admin = validated_data.pop("is_admin", instance.user.role == User.Role.ADMIN)
        validated_data["is_driver"] = is_driver = True  # every employee can be made captain of a car
        for field, value in user_data.items():
            setattr(instance.user, field, value)
        instance.user.username = validated_data.get("employee_id", instance.employee_id)
        instance.user.is_active = validated_data.get("is_active", instance.is_active)
        instance.user.role = self._role(is_admin, is_driver)
        if instance.user.role == User.Role.ADMIN:
            instance.user.is_active = True  # never lock the admin out from the employee list
        instance.user.save()
        employee = super().update(instance, validated_data)
        driver = Driver.objects.filter(user=instance.user).first()
        if is_driver and driver is None:
            Driver.objects.create(user=instance.user, phone=employee.phone, is_active=employee.is_active)
        elif is_driver and driver is not None:
            driver.phone = employee.phone
            driver.is_active = employee.is_active
            driver.save(update_fields=["phone", "is_active"])
        return employee


class DriverSerializer(serializers.ModelSerializer):
    username = serializers.CharField(source="user.username")
    email = serializers.EmailField(source="user.email")
    first_name = serializers.CharField(source="user.first_name", required=False, allow_blank=True)
    last_name = serializers.CharField(source="user.last_name", required=False, allow_blank=True)

    class Meta:
        model = Driver
        fields = ("id", "phone", "is_active", "username", "email",
                  "first_name", "last_name")

    def validate_username(self, value):
        qs = User.objects.filter(username__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.user_id)
        if qs.exists():
            raise serializers.ValidationError("This username is already in use.")
        return value

    def validate_email(self, value):
        qs = User.objects.filter(email__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.user_id)
        if qs.exists():
            raise serializers.ValidationError("This email is already in use.")
        return value

    @transaction.atomic
    def create(self, validated_data):
        user_data = validated_data.pop("user")
        user = User(**user_data, role=User.Role.DRIVER)
        user.set_unusable_password()
        user.save()
        return Driver.objects.create(user=user, **validated_data)

    @transaction.atomic
    def update(self, instance, validated_data):
        user_data = validated_data.pop("user", {})
        for field, value in user_data.items():
            setattr(instance.user, field, value)
        instance.user.is_active = validated_data.get("is_active", instance.is_active)
        instance.user.save()
        return super().update(instance, validated_data)


class VehicleSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=80)

    class Meta:
        model = Vehicle
        fields = "__all__"
        read_only_fields = ("registration_number", "vehicle_type", "created_at")
        extra_kwargs = {"seat_capacity": {"required": False}}

    def validate_seat_capacity(self, value):
        # Seats include the captain: 5 seats = 1 captain + 4 passengers.
        if not 2 <= value <= 20:
            raise serializers.ValidationError("Seats must be between 2 and 20 (the captain counts as one).")
        if self.instance:
            for ov in self.instance.outing_assignments.exclude(outing__status__in=["completed", "cancelled"]).filter(outing__is_deleted=False).select_related("outing"):
                people = 1 + ov.passengers.count()
                if people > value:
                    raise serializers.ValidationError(f"{ov.outing.name} already has {people} people in this car. Take some out first.")
        return value

    def validate_plate_number(self, value):
        value = " ".join((value or "").upper().split())
        if value:
            clash = Vehicle.objects.filter(plate_number__iexact=value)
            if self.instance:
                clash = clash.exclude(pk=self.instance.pk)
            if clash.exists():
                raise serializers.ValidationError(f"Another car already has the number {value}.")
        return value

    def validate_photo(self, value):
        value = value or ""
        if value and not value.startswith(("data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,")):
            raise serializers.ValidationError("Choose a photo file (JPG or PNG).")
        if len(value) > 700_000:
            raise serializers.ValidationError("This photo is too large. Choose a smaller one.")
        return value

    def create(self, validated_data):
        registration_number = f"CAR-{uuid.uuid4().hex[:12].upper()}"
        return Vehicle.objects.create(
            registration_number=registration_number,
            vehicle_type="Car",
            **{"seat_capacity": 5, **validated_data},
        )


class OutingSerializer(serializers.ModelSerializer):
    class Meta:
        model = Outing
        fields = ("id", "name", "date", "destination", "destination_latitude", "destination_longitude", "attendees", "cars", "departure_location",
                  "departure_time", "expected_return_time", "description", "status", "created_at", "updated_at")
        extra_kwargs = {"attendees": {"required": False}, "cars": {"required": False}}
        read_only_fields = ("created_at", "updated_at")

    def validate(self, attrs):
        if self.instance and self.instance.status == Outing.Status.COMPLETED:
            raise serializers.ValidationError("This outing is completed and can no longer be changed.")
        lat = attrs.get("destination_latitude", getattr(self.instance, "destination_latitude", None))
        lng = attrs.get("destination_longitude", getattr(self.instance, "destination_longitude", None))
        if (lat is None) != (lng is None):
            raise serializers.ValidationError({"destination_latitude": "Give both latitude and longitude, or neither."})
        if lat is not None and not -90 <= lat <= 90:
            raise serializers.ValidationError({"destination_latitude": "Latitude must be between -90 and 90."})
        if lng is not None and not -180 <= lng <= 180:
            raise serializers.ValidationError({"destination_longitude": "Longitude must be between -180 and 180."})
        if self.instance and "attendees" in attrs and attrs["attendees"]:
            # Someone already in a car can't be marked as not coming; take them out of the car first.
            keep = {employee.pk for employee in attrs["attendees"]}
            in_car = PassengerAssignment.objects.filter(outing_vehicle__outing=self.instance).exclude(employee_id__in=keep) \
                .select_related("employee__user", "outing_vehicle__vehicle")
            driving = [ov for ov in self.instance.outing_vehicles.select_related("driver__user", "vehicle")
                       if Employee.objects.filter(user__email__iexact=ov.driver.user.email).exclude(pk__in=keep).exists()]
            names = [f"{p.employee.user.get_full_name() or p.employee.employee_id} (in {p.outing_vehicle.vehicle})" for p in in_car]
            names += [f"{ov.driver.user.get_full_name() or ov.driver.user.username} (captain of {ov.vehicle})" for ov in driving]
            if names:
                raise serializers.ValidationError({"attendees": "Remove these people from their car first: " + ", ".join(names) + "."})
        if self.instance and "cars" in attrs and attrs["cars"]:
            # A car with a captain or passengers on this outing can't be unticked; take them out first.
            keep = {vehicle.pk for vehicle in attrs["cars"]}
            used = self.instance.outing_vehicles.exclude(vehicle_id__in=keep).select_related("vehicle")
            if used:
                raise serializers.ValidationError({"cars": "Take everyone out of these cars first: " + ", ".join(str(ov.vehicle) for ov in used) + "."})
        departure = attrs.get("departure_time", getattr(self.instance, "departure_time", None))
        returned = attrs.get("expected_return_time", getattr(self.instance, "expected_return_time", None))
        if departure and returned and returned <= departure:
            raise serializers.ValidationError({"expected_return_time": "Must be after departure time."})
        return attrs

    def create(self, validated_data):
        attendees = validated_data.pop("attendees", None)
        cars = validated_data.pop("cars", None)
        outing = Outing.objects.create(created_by=self.context["request"].user, **validated_data)
        if attendees is not None:
            outing.attendees.set(attendees)
        if cars is not None:
            outing.cars.set(cars)
        return outing


class OutingVehicleSerializer(serializers.ModelSerializer):
    class Meta:
        model = OutingVehicle
        fields = ("id", "outing", "vehicle", "driver", "created_at")
        read_only_fields = ("created_at",)

    def validate(self, attrs):
        outing = attrs.get("outing", getattr(self.instance, "outing", None))
        vehicle = attrs.get("vehicle", getattr(self.instance, "vehicle", None))
        driver = attrs.get("driver", getattr(self.instance, "driver", None))
        if outing and outing.is_deleted:
            raise serializers.ValidationError("Cannot assign a car to a deleted outing.")
        if outing and outing.status in {Outing.Status.CANCELLED, Outing.Status.COMPLETED}:
            raise serializers.ValidationError("Cars cannot be assigned to cancelled or completed outings.")
        if vehicle and not vehicle.is_active:
            raise serializers.ValidationError({"vehicle": "Select an active vehicle."})
        if outing and vehicle and outing.cars.exists() and not outing.cars.filter(pk=vehicle.pk).exists():
            raise serializers.ValidationError({"vehicle": f"{vehicle} is not one of the cars chosen for {outing.name}."})
        if driver and not driver.is_active:
            raise serializers.ValidationError({"driver": "Select an active captain."})
        if outing and driver:
            other = OutingVehicle.objects.filter(outing=outing, driver=driver).exclude(pk=getattr(self.instance, "pk", None)).select_related("vehicle").first()
            if other:
                raise serializers.ValidationError({"driver": f"{driver.user.get_full_name() or driver.user.username} is already captain of {other.vehicle} on this outing."})
        return attrs


class PassengerAssignmentSerializer(serializers.ModelSerializer):
    class Meta:
        model = PassengerAssignment
        fields = ("id", "outing_vehicle", "employee", "pickup_address", "pickup_latitude",
                  "pickup_longitude", "pickup_time", "pickup_status", "route_order", "created_at")
        read_only_fields = ("route_order", "created_at")

    def validate(self, attrs):
        if "employee" in attrs:
            car = attrs.get("outing_vehicle") or getattr(self.instance, "outing_vehicle", None)
            outing = car.outing if car else None
            if outing and outing.attendees.exists() and not outing.attendees.filter(pk=attrs["employee"].pk).exists():
                raise serializers.ValidationError({"employee": f"{attrs['employee'].user.get_full_name() or attrs['employee'].employee_id} is not marked as coming to {outing.name}. Tick them in the outing's 'Who is coming' list first."})
        if self.instance and "employee" in attrs:
            employee = attrs["employee"]
            if not employee.is_active or not employee.user.is_active:
                raise serializers.ValidationError({"employee": "Select an active employee."})
            duplicate = PassengerAssignment.objects.filter(
                outing_vehicle__outing=self.instance.outing_vehicle.outing, employee=employee
            ).exclude(pk=self.instance.pk).exists()
            if duplicate:
                raise serializers.ValidationError({"employee": "This employee is already assigned to this outing."})
        target = attrs.get("outing_vehicle")
        if self.instance and target and target.pk != self.instance.outing_vehicle_id:
            if target.outing_id != self.instance.outing_vehicle.outing_id:
                raise serializers.ValidationError({"outing_vehicle": "Passengers can only be moved to a car in the same outing."})
            if target.passengers.count() >= target.vehicle.passenger_seats:
                raise serializers.ValidationError({"outing_vehicle": f"{target.vehicle} has no free seats."})
        return attrs
    @transaction.atomic
    def create(self, validated_data):
        outing_vehicle = OutingVehicle.objects.select_for_update().select_related("vehicle", "outing").get(
            pk=validated_data["outing_vehicle"].pk
        )
        if outing_vehicle.outing.is_deleted:
            raise serializers.ValidationError({"outing_vehicle": "This outing has been deleted."})
        if outing_vehicle.outing.status in {Outing.Status.CANCELLED, Outing.Status.COMPLETED}:
            raise serializers.ValidationError({"outing_vehicle": "Passengers cannot be assigned to cancelled or completed outings."})
        employee = validated_data["employee"]
        if not employee.is_active or not employee.user.is_active:
            raise serializers.ValidationError({"employee": "Select an active employee."})
        if outing_vehicle.passengers.filter(employee=employee).exists():
            raise serializers.ValidationError({"employee": "This employee is already assigned to this vehicle."})
        if PassengerAssignment.objects.filter(
            outing_vehicle__outing=outing_vehicle.outing, employee=employee
        ).exists():
            raise serializers.ValidationError({"employee": "This employee is already assigned to this outing."})
        if outing_vehicle.passengers.count() >= outing_vehicle.vehicle.passenger_seats:
            raise serializers.ValidationError({"outing_vehicle": "This vehicle has reached its passenger capacity."})
        validated_data["outing_vehicle"] = outing_vehicle
        return super().create(validated_data)


class TripStartSerializer(serializers.Serializer):
    outing_vehicle = serializers.IntegerField(min_value=1)

    def validate_outing_vehicle(self, value):
        try:
            assignment = OutingVehicle.objects.select_related("outing").get(pk=value)
        except OutingVehicle.DoesNotExist:
            raise serializers.ValidationError("Vehicle assignment not found.")
        if assignment.outing.is_deleted:
            raise serializers.ValidationError("This outing has been deleted.")
        if assignment.driver.user_id != self.context["request"].user.id:
            raise serializers.ValidationError("You are not assigned to this vehicle trip.")
        if not assignment.driver.is_active or not assignment.vehicle.is_active:
            raise serializers.ValidationError("The assigned captain or vehicle is inactive.")
        if assignment.outing.status not in {Outing.Status.SCHEDULED, Outing.Status.ACTIVE}:
            raise serializers.ValidationError("Only a scheduled outing can be started.")
        return assignment


class LocationUpdateSerializer(serializers.Serializer):
    outing_vehicle = serializers.IntegerField(min_value=1)
    latitude = serializers.DecimalField(max_digits=9, decimal_places=6, min_value=-90, max_value=90)
    longitude = serializers.DecimalField(max_digits=9, decimal_places=6, min_value=-180, max_value=180)
    accuracy_meters = serializers.FloatField(min_value=0, max_value=10000)
    recorded_at = serializers.DateTimeField()

    def validate_recorded_at(self, value):
        now = timezone.now()
        if value > now + timedelta(minutes=2):
            raise serializers.ValidationError("Timestamp cannot be in the future.")
        if value < now - timedelta(minutes=10):
            raise serializers.ValidationError("Location update is too old; send a current GPS fix.")
        return value


class PickupStatusUpdateSerializer(serializers.Serializer):
    # captain_waiting: the captain is at the pickup point waiting (true) or not any more (false).
    captain_waiting = serializers.BooleanField(required=False)
    status = serializers.ChoiceField(required=False, choices=[
        (PassengerAssignment.PickupStatus.WAITING, "Waiting"),
        (PassengerAssignment.PickupStatus.PICKED_UP, "Picked Up"),
        (PassengerAssignment.PickupStatus.NOT_AVAILABLE, "Not Available"),
    ])

    def validate(self, attrs):
        if "status" not in attrs and "captain_waiting" not in attrs:
            raise serializers.ValidationError("Send a status or captain_waiting.")
        return attrs

