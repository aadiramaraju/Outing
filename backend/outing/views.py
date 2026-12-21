import json
from datetime import timedelta

from django.core.serializers.json import DjangoJSONEncoder
from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.serializers import TokenRefreshSerializer
from rest_framework_simplejwt.tokens import RefreshToken

import math

from .models import (
    Driver, Employee, Outing, OutingVehicle, PassengerAssignment, TripTracking,
    Vehicle, VehicleLatestLocation, VehicleLocation,
)
from .permissions import IsAdmin, IsDriver
from .serializers import (
    DriverSerializer, EmployeeSerializer, LoginSerializer, LogoutSerializer, OutingSerializer,
    LocationUpdateSerializer, OutingVehicleSerializer, PassengerAssignmentSerializer,
    PickupStatusUpdateSerializer, TripStartSerializer, VehicleSerializer,
)


class LoginView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_scope = "login"

    def post(self, request):
        serializer = LoginSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        return Response(serializer.validated_data)


class TokenRefreshView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = TokenRefreshSerializer(data=request.data)
        try:
            serializer.is_valid(raise_exception=True)
        except TokenError:
            return Response({"detail": "Invalid or expired refresh token."}, status=status.HTTP_401_UNAUTHORIZED)
        return Response(serializer.validated_data)


class LogoutView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = LogoutSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            refresh = RefreshToken(serializer.validated_data["refresh"])
            if str(refresh.get("user_id")) != str(request.user.pk):
                return Response({"detail": "Refresh token does not belong to this user."}, status=403)
            refresh.blacklist()
        except TokenError:
            return Response({"detail": "Invalid or expired refresh token."}, status=status.HTTP_400_BAD_REQUEST)
        return Response(status=status.HTTP_204_NO_CONTENT)


class MyOutingView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        complete_past_outings()
        _switch_off_silent_trips()
        user = request.user
        # Anyone can ride in one car and be captain of another (on different outings): each trip says which.
        if user.role not in ("employee", "admin", "driver"):
            return Response({"detail": "This endpoint is for assigned employees and captains."}, status=403)
        # Finished (completed) and cancelled outings no longer show on the ride screens.
        assignments = OutingVehicle.objects.filter(outing__is_deleted=False).exclude(
            outing__status__in=[Outing.Status.COMPLETED, Outing.Status.CANCELLED]
        ).select_related(
            "outing", "vehicle", "driver__user"
        ).prefetch_related("passengers__employee__user").filter(Q(passengers__employee__user=user) | Q(driver__user=user))

        items = []
        for assignment in assignments.distinct().order_by("outing__date", "outing__departure_time"):
            outing = assignment.outing
            trip = getattr(assignment, "tracking", None)
            captain = assignment.driver.user_id == user.id
            rider = not captain
            passengers = []
            my_pickup = None
            for passenger in assignment.passengers.all():
                row = {
                    "pickup_id": passenger.pk,
                    "is_self": rider and passenger.employee.user_id == user.id,
                    "name": passenger.employee.user.get_full_name() or passenger.employee.user.username,
                    "pickup_status": passenger.pickup_status,
                    "route_order": passenger.route_order,
                    "captain_waiting_since": passenger.captain_waiting_since,
                    "passenger_waiting_since": passenger.passenger_waiting_since,
                }
                # Captains see pickup instructions for their passengers. Employees see only their own address.
                if captain or passenger.employee.user_id == user.id:
                    row.update({
                        "pickup_address": passenger.pickup_address,
                        "pickup_latitude": str(passenger.pickup_latitude) if passenger.pickup_latitude is not None else None,
                        "pickup_longitude": str(passenger.pickup_longitude) if passenger.pickup_longitude is not None else None,
                        "pickup_time": passenger.pickup_time,
                    })
                if rider and passenger.employee.user_id == user.id:
                    my_pickup = row.copy()
                    my_pickup.update({
                        "route_eta_minutes": passenger.route_eta_minutes,
                        "route_distance_km": passenger.route_distance_km,
                        "route_updated_at": passenger.route_updated_at,
                    })
                passengers.append(row)
            item = {
                "outing_vehicle_id": assignment.pk,
                "outing": {
                    "id": outing.id, "name": outing.name, "date": outing.date,
                    "destination": outing.destination, "destination_latitude": outing.destination_latitude, "destination_longitude": outing.destination_longitude, "departure_location": outing.departure_location,
                    "departure_time": outing.departure_time, "expected_return_time": outing.expected_return_time,
                    "status": outing.status,
                },
                "vehicle": {
                    "id": assignment.vehicle_id, "name": assignment.vehicle.name, "plate_number": assignment.vehicle.plate_number,
                },
                "driver": {
                    "name": assignment.driver.user.get_full_name() or assignment.driver.user.username,
                    "phone": assignment.driver.phone,
                },
                "trip_status": trip.status if trip else "not_started",
                "passengers": passengers,
                "my_role": "captain" if captain else "passenger",
            }
            if rider:
                item["my_pickup"] = my_pickup
            if trip and hasattr(trip, "latest_location"):
                location = trip.latest_location
                item["latest_location"] = {
                    "latitude": str(location.latitude), "longitude": str(location.longitude),
                    "accuracy_meters": location.accuracy_meters, "recorded_at": location.recorded_at,
                }
            items.append(item)
        return Response(items)


def complete_past_outings():
    """An outing whose date has passed is completed automatically (cancelled ones stay cancelled).
    An outing is only Active on its own date: one marked Active before then goes back to Scheduled."""
    today = timezone.localdate()
    Outing.objects.filter(is_deleted=False, date__lt=today) \
        .exclude(status__in=[Outing.Status.COMPLETED, Outing.Status.CANCELLED]) \
        .update(status=Outing.Status.COMPLETED, updated_at=timezone.now())
    Outing.objects.filter(is_deleted=False, date__gt=today, status=Outing.Status.ACTIVE) \
        .update(status=Outing.Status.SCHEDULED, updated_at=timezone.now())


def _activate_on_outing_day(outing):
    """A captain is sharing live location: the outing turns Active, but only on the outing's own date."""
    if outing.status == Outing.Status.SCHEDULED and outing.date == timezone.localdate():
        outing.status = Outing.Status.ACTIVE
        outing.save(update_fields=["status", "updated_at"])


class AdminModelViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated, IsAdmin]

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        complete_past_outings()


class EmployeeViewSet(AdminModelViewSet):
    queryset = Employee.objects.select_related("user").all().order_by("employee_id")
    serializer_class = EmployeeSerializer

    def destroy(self, request, *args, **kwargs):
        employee = self.get_object()
        employee.is_active = False
        employee.save(update_fields=["is_active"])
        if employee.user.role != "admin":  # removing the admin from the list must not block their sign-in
            employee.user.is_active = False
            employee.user.save(update_fields=["is_active"])
        return Response(status=status.HTTP_204_NO_CONTENT)


class DriverViewSet(AdminModelViewSet):
    queryset = Driver.objects.select_related("user").all().order_by("user__last_name", "user__first_name")
    serializer_class = DriverSerializer

    def destroy(self, request, *args, **kwargs):
        driver = self.get_object()
        driver.is_active = False
        driver.save(update_fields=["is_active"])
        driver.user.is_active = False
        driver.user.save(update_fields=["is_active"])
        return Response(status=status.HTTP_204_NO_CONTENT)


class VehicleViewSet(AdminModelViewSet):
    queryset = Vehicle.objects.all().order_by("name")
    serializer_class = VehicleSerializer

    def destroy(self, request, *args, **kwargs):
        vehicle = self.get_object()
        vehicle.is_active = False
        vehicle.save(update_fields=["is_active"])
        return Response(status=status.HTTP_204_NO_CONTENT)


class OutingViewSet(AdminModelViewSet):
    queryset = Outing.objects.filter(is_deleted=False).prefetch_related("attendees", "cars").order_by("-date", "name")
    serializer_class = OutingSerializer

    def destroy(self, request, *args, **kwargs):
        outing = self.get_object()
        if outing.status == Outing.Status.COMPLETED:
            return Response({"detail": "A finished trip can't be deleted."}, status=status.HTTP_400_BAD_REQUEST)
        outing.is_deleted = True
        outing.save(update_fields=["is_deleted", "updated_at"])
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"], url_path="captains")
    def captains(self, request, pk=None):
        """Change captains on this outing in one step: {"cars": {"<car on outing id>": <employee id>, ...}}.
        Handles a passenger becoming captain (their seat is freed) and two captains trading cars."""
        outing = self.get_object()
        if outing.status in {Outing.Status.CANCELLED, Outing.Status.COMPLETED}:
            raise ValidationError({"detail": "This outing is closed, so captains can't change."})
        wanted = request.data.get("cars") or {}
        if not isinstance(wanted, dict) or not wanted:
            raise ValidationError({"cars": "Say which car gets which captain."})
        with transaction.atomic():
            cars = {car.pk: car for car in OutingVehicle.objects.select_for_update().filter(outing=outing).select_related("driver__user", "vehicle")}
            plan = {}
            for car_id, employee_id in wanted.items():
                car = cars.get(int(car_id))
                if car is None:
                    raise ValidationError({"cars": "That car is not on this outing."})
                employee = Employee.objects.select_related("user").filter(pk=employee_id).first()
                if employee is None or not employee.is_active or not employee.user.is_active:
                    raise ValidationError({"cars": "Choose an active employee as captain."})
                if outing.attendees.exists() and not outing.attendees.filter(pk=employee.pk).exists():
                    raise ValidationError({"cars": f"{employee.user.get_full_name() or employee.employee_id} is not marked as coming to {outing.name}."})
                plan[car.pk] = employee
            # After the change, nobody may be captain of two cars.
            final = {car_id: car.driver.user_id for car_id, car in cars.items()}
            final.update({car_id: employee.user_id for car_id, employee in plan.items()})
            if len(set(final.values())) != len(final):
                raise ValidationError({"cars": "One person can't be captain of two cars. Choose a new captain for the other car too."})
            for car_id, employee in plan.items():
                driver, _ = Driver.objects.get_or_create(user=employee.user, defaults={"phone": employee.phone, "is_active": True})
                if not driver.is_active:
                    driver.is_active = True
                    driver.save(update_fields=["is_active"])
                if not employee.is_driver:
                    employee.is_driver = True
                    employee.save(update_fields=["is_driver"])
                # A captain doesn't also sit as a passenger on this outing.
                PassengerAssignment.objects.filter(outing_vehicle__outing=outing, employee=employee).delete()
                car = cars[car_id]
                car.driver = driver
                car.save(update_fields=["driver"])
        _broadcast_pickups_changed(*cars.keys())
        return Response(OutingVehicleSerializer(cars.values(), many=True).data)


class OutingVehicleViewSet(AdminModelViewSet):
    queryset = OutingVehicle.objects.filter(outing__is_deleted=False).select_related("outing", "vehicle", "driver__user").all()
    serializer_class = OutingVehicleSerializer


class PassengerAssignmentViewSet(AdminModelViewSet):
    queryset = PassengerAssignment.objects.filter(outing_vehicle__outing__is_deleted=False).select_related(
        "employee__user", "outing_vehicle__outing", "outing_vehicle__vehicle"
    ).all()
    serializer_class = PassengerAssignmentSerializer

    # Pickup points and seats change here: tell the open employee, driver and map screens to reload.
    def perform_create(self, serializer):
        passenger = serializer.save()
        _broadcast_pickups_changed(passenger.outing_vehicle_id)

    def perform_update(self, serializer):
        before = serializer.instance.outing_vehicle_id
        passenger = serializer.save()
        _broadcast_pickups_changed(before, passenger.outing_vehicle_id)

    def perform_destroy(self, instance):
        vehicle_id = instance.outing_vehicle_id
        instance.delete()
        _broadcast_pickups_changed(vehicle_id)

    def get_queryset(self):
        queryset = super().get_queryset()
        outing_id = self.request.query_params.get("outing")
        if outing_id:
            queryset = queryset.filter(outing_vehicle__outing_id=outing_id)
        return queryset


def _tracking_access_queryset(user):
    assignments = OutingVehicle.objects.filter(outing__is_deleted=False)
    if user.role == "admin":
        return assignments
    if user.role in ("employee", "driver"):
        # Cars this person is captain of, or rides in.
        return assignments.filter(Q(driver__user=user) | Q(passengers__employee__user=user)).distinct()
    return assignments.none()


def _location_payload(trip):
    assignment = trip.outing_vehicle
    location = getattr(trip, "latest_location", None)
    return {
        "outing_vehicle": assignment.pk,
        "outing_id": assignment.outing_id,
        "outing_name": assignment.outing.name,
        "vehicle": assignment.vehicle.name,
        "driver": assignment.driver.user.get_full_name() or assignment.driver.user.username,
        "status": trip.status,
        "started_at": trip.started_at,
        "stopped_at": trip.stopped_at,
        "location": ({
            "latitude": str(location.latitude), "longitude": str(location.longitude),
            "accuracy_meters": location.accuracy_meters, "recorded_at": location.recorded_at,
        } if location else None),
    }


def _json_safe(payload):
    """Turn datetimes/decimals into plain JSON values so channel layers and sockets can send them."""
    return json.loads(json.dumps(payload, cls=DjangoJSONEncoder))


def _broadcast_pickups_changed(*outing_vehicle_ids):
    channel_layer = get_channel_layer()
    if not channel_layer:
        return
    for vehicle_id in {vehicle_id for vehicle_id in outing_vehicle_ids if vehicle_id}:
        transaction.on_commit(lambda vehicle_id=vehicle_id: async_to_sync(channel_layer.group_send)(
            f"trip_{vehicle_id}", {"type": "pickups.changed", "outing_vehicle": vehicle_id}
        ))


# A car whose phone has sent nothing for this long (browser closed, phone off, no signal)
# is switched to "location off", so it doesn't stay "on" for hours. The driver's page turns
# it back on by itself with the next GPS fix.
SILENT_TRIP_OFF_AFTER = timedelta(minutes=20)
# A car that stays within PARKED_RADIUS_M for PARKED_OFF_AFTER is switched off and stays off
# until the driver turns location on again.
PARKED_OFF_AFTER = timedelta(hours=1)
PARKED_RADIUS_M = 150
PARKED_MESSAGE = "Location was turned off because the car hasn't moved for an hour. Turn it on again when you start driving."


def _metres_between(lat1, lng1, lat2, lng2):
    lat1, lng1, lat2, lng2 = (math.radians(float(value)) for value in (lat1, lng1, lat2, lng2))
    a = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    return 12742000 * math.asin(math.sqrt(a))


def _switch_off(trip, reason, when):
    updated = TripTracking.objects.filter(pk=trip.pk, status=TripTracking.Status.ACTIVE).update(
        status=TripTracking.Status.NOT_STARTED, stopped_at=when, off_reason=reason, updated_at=timezone.now()
    )
    if updated:
        _broadcast_trip(trip)
    return bool(updated)


def _switch_off_silent_trips():
    now = timezone.now()
    cutoff = now - SILENT_TRIP_OFF_AFTER
    active = TripTracking.objects.filter(status=TripTracking.Status.ACTIVE)
    for trip in active.filter(latest_location__moved_at__lt=now - PARKED_OFF_AFTER):
        _switch_off(trip, "parked", now)
    silent = active.filter(
        Q(latest_location__received_at__lt=cutoff)
        | Q(latest_location__isnull=True, started_at__lt=cutoff)
    ).select_related("latest_location")
    for trip in silent:
        last_heard = getattr(getattr(trip, "latest_location", None), "received_at", None) or trip.started_at
        _switch_off(trip, "silent", last_heard)


def _broadcast_trip(trip):
    """Push a trip's current status/location to everyone watching that car."""
    channel_layer = get_channel_layer()
    if not channel_layer:
        return
    trip = TripTracking.objects.select_related(
        "outing_vehicle__outing", "outing_vehicle__vehicle", "outing_vehicle__driver__user"
    ).get(pk=trip.pk)
    async_to_sync(channel_layer.group_send)(
        f"trip_{trip.outing_vehicle_id}",
        {"type": "vehicle.location", "location": _json_safe(_location_payload(trip))},
    )


class TripStartView(APIView):
    permission_classes = [IsAuthenticated, IsDriver]

    def post(self, request):
        serializer = TripStartSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        assignment = serializer.validated_data["outing_vehicle"]
        with transaction.atomic():
            assignment = OutingVehicle.objects.select_for_update().select_related("outing").get(pk=assignment.pk)
            if assignment.driver.user_id != request.user.id:
                return Response({"detail": "You are not assigned to this vehicle trip."}, status=403)
            active_elsewhere = TripTracking.objects.filter(
                outing_vehicle__driver=assignment.driver,
                status=TripTracking.Status.ACTIVE,
            ).exclude(outing_vehicle=assignment).exists()
            if active_elsewhere:
                return Response({"detail": "You already have another active trip."}, status=409)
            trip, _ = TripTracking.objects.get_or_create(outing_vehicle=assignment)
            # Drivers only switch location on/off, so a previously ended trip can go live again.
            if trip.status in (TripTracking.Status.NOT_STARTED, TripTracking.Status.STOPPED):
                trip.status = TripTracking.Status.ACTIVE
                trip.started_at = timezone.now()
                trip.stopped_at = None
                trip.off_reason = ""
                trip.save(update_fields=["status", "started_at", "stopped_at", "off_reason", "updated_at"])
                VehicleLatestLocation.objects.filter(trip=trip).update(anchor_latitude=None, anchor_longitude=None, moved_at=None)
            _activate_on_outing_day(assignment.outing)
        _broadcast_trip(trip)
        return Response({"status": trip.status, "started_at": trip.started_at}, status=200)


class TripStopView(APIView):
    permission_classes = [IsAuthenticated, IsDriver]

    def post(self, request):
        assignment_id = request.data.get("outing_vehicle")
        if not assignment_id:
            return Response({"outing_vehicle": ["This field is required."]}, status=400)
        with transaction.atomic():
            try:
                assignment = OutingVehicle.objects.select_for_update().get(
                    pk=assignment_id, driver__user=request.user
                )
            except (OutingVehicle.DoesNotExist, ValueError, TypeError):
                return Response({"detail": "Assigned vehicle trip not found."}, status=404)
            try:
                trip = TripTracking.objects.select_for_update().get(outing_vehicle=assignment)
            except TripTracking.DoesNotExist:
                return Response({"detail": "Trip has not been started."}, status=409)
            if trip.status != TripTracking.Status.ACTIVE:
                return Response({"detail": "Trip is not active."}, status=409)
            trip.status = TripTracking.Status.STOPPED
            trip.stopped_at = timezone.now()
            trip.save(update_fields=["status", "stopped_at", "updated_at"])
        _broadcast_trip(trip)
        return Response({"status": trip.status, "stopped_at": trip.stopped_at})


class TripPauseView(APIView):
    permission_classes = [IsAuthenticated, IsDriver]

    def post(self, request):
        assignment_id = request.data.get("outing_vehicle")
        if not assignment_id:
            return Response({"outing_vehicle": ["This field is required."]}, status=400)
        with transaction.atomic():
            try:
                assignment = OutingVehicle.objects.select_for_update().get(
                    pk=assignment_id, driver__user=request.user
                )
            except (OutingVehicle.DoesNotExist, ValueError, TypeError):
                return Response({"detail": "Assigned vehicle trip not found."}, status=404)
            try:
                trip = TripTracking.objects.select_for_update().get(outing_vehicle=assignment)
            except TripTracking.DoesNotExist:
                return Response({"detail": "Trip has not been started."}, status=409)
            if trip.status == TripTracking.Status.ACTIVE:
                trip.status = TripTracking.Status.NOT_STARTED
                trip.stopped_at = timezone.now()
                trip.save(update_fields=["status", "stopped_at", "updated_at"])
        _broadcast_trip(trip)
        return Response({"status": trip.status, "stopped_at": trip.stopped_at})


class LocationUpdateView(APIView):
    permission_classes = [IsAuthenticated, IsDriver]
    throttle_scope = "gps"

    def post(self, request):
        serializer = LocationUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            with transaction.atomic():
                trip = TripTracking.objects.select_for_update().select_related(
                    "outing_vehicle__outing", "outing_vehicle__vehicle", "outing_vehicle__driver__user"
                ).get(outing_vehicle_id=data["outing_vehicle"], outing_vehicle__driver__user=request.user, outing_vehicle__outing__is_deleted=False)
                if trip.status != TripTracking.Status.ACTIVE:
                    if trip.off_reason == "parked":
                        return Response({"detail": PARKED_MESSAGE, "code": "parked"}, status=409)
                    return Response({"detail": "Start the assigned trip before sending GPS updates."}, status=409)
                latest = getattr(trip, "latest_location", None)
                if latest and data["recorded_at"] < latest.recorded_at:
                    return Response({"detail": "Location timestamp is older than the latest accepted fix."}, status=400)
                location_values = {
                    "latitude": data["latitude"], "longitude": data["longitude"],
                    "accuracy_meters": data["accuracy_meters"], "recorded_at": data["recorded_at"],
                }
                # Has the car really moved (beyond GPS drift) since the last anchor point?
                now = timezone.now()
                anchored = latest and latest.anchor_latitude is not None and latest.moved_at
                if anchored and _metres_between(latest.anchor_latitude, latest.anchor_longitude,
                                                data["latitude"], data["longitude"]) <= PARKED_RADIUS_M:
                    moved = {"anchor_latitude": latest.anchor_latitude, "anchor_longitude": latest.anchor_longitude, "moved_at": latest.moved_at}
                else:
                    moved = {"anchor_latitude": data["latitude"], "anchor_longitude": data["longitude"], "moved_at": now}
                VehicleLatestLocation.objects.update_or_create(trip=trip, defaults={**location_values, **moved})
                # Location left on from the day before: the outing turns Active once its date arrives.
                _activate_on_outing_day(trip.outing_vehicle.outing)
                if settings.STORE_LOCATION_HISTORY:
                    VehicleLocation.objects.create(trip=trip, **location_values)
                trip.refresh_from_db()
        except TripTracking.DoesNotExist:
            return Response({"detail": "Assigned trip has not been started."}, status=409)
        if moved["moved_at"] < now - PARKED_OFF_AFTER and _switch_off(trip, "parked", now):
            return Response({"detail": PARKED_MESSAGE, "code": "parked"}, status=409)
        channel_layer = get_channel_layer()
        if channel_layer:
            async_to_sync(channel_layer.group_send)(
                f"trip_{trip.outing_vehicle_id}",
                {"type": "vehicle.location", "location": _json_safe(_location_payload(trip))},
            )
        return Response({"accepted": True, "recorded_at": data["recorded_at"]}, status=202)


class LatestLocationsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        _switch_off_silent_trips()
        assignments = _tracking_access_queryset(request.user)
        trips = TripTracking.objects.filter(
            outing_vehicle__in=assignments
        ).select_related("outing_vehicle__outing", "outing_vehicle__vehicle", "outing_vehicle__driver__user").prefetch_related("latest_location")
        return Response([_location_payload(trip) for trip in trips.order_by("outing_vehicle__outing_id")])


class OutingTrackingView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, outing_id):
        _switch_off_silent_trips()
        assignments = _tracking_access_queryset(request.user).filter(outing_id=outing_id)
        trips = TripTracking.objects.filter(outing_vehicle__in=assignments).select_related(
            "outing_vehicle__outing", "outing_vehicle__vehicle", "outing_vehicle__driver__user"
        ).prefetch_related("latest_location")
        rows = []
        for trip in trips:
            row = _location_payload(trip)
            if settings.STORE_LOCATION_HISTORY:
                row["history"] = list(trip.location_history.order_by("recorded_at").values(
                    "latitude", "longitude", "accuracy_meters", "recorded_at"
                ))
            rows.append(row)
        return Response(rows)


class PickupStatusView(APIView):
    permission_classes = [IsAuthenticated, IsDriver]

    def patch(self, request, pickup_id):
        serializer = PickupStatusUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            try:
                pickup = PassengerAssignment.objects.select_for_update().select_related(
                    "outing_vehicle__driver__user"
                ).get(pk=pickup_id, outing_vehicle__driver__user=request.user, outing_vehicle__outing__is_deleted=False)
            except PassengerAssignment.DoesNotExist:
                return Response({"detail": "Passenger pickup not found for this captain."}, status=404)
            data = serializer.validated_data
            # Captains can switch between waiting / picked up at any time, e.g. to fix a mistake.
            if "status" in data:
                pickup.pickup_status = data["status"]
            if "captain_waiting" in data:
                pickup.captain_waiting_since = timezone.now() if data["captain_waiting"] else None
                if data["captain_waiting"]:
                    pickup.pickup_status = PassengerAssignment.PickupStatus.WAITING
            if pickup.pickup_status != PassengerAssignment.PickupStatus.WAITING:
                # Picked up: nobody is waiting any more.
                pickup.captain_waiting_since = None
                pickup.passenger_waiting_since = None
            pickup.save(update_fields=["pickup_status", "captain_waiting_since", "passenger_waiting_since"])
        _broadcast_pickups_changed(pickup.outing_vehicle_id)
        channel_layer = get_channel_layer()
        if channel_layer:
            async_to_sync(channel_layer.group_send)(
                f"trip_{pickup.outing_vehicle_id}",
                {"type": "pickup.status", "pickup": {
                    "outing_vehicle": pickup.outing_vehicle_id, "pickup_id": pickup.pk, "pickup_status": pickup.pickup_status,
                }},
            )
        return Response({"id": pickup.pk, "pickup_status": pickup.pickup_status,
                         "captain_waiting_since": pickup.captain_waiting_since, "passenger_waiting_since": pickup.passenger_waiting_since})


class MyPickupWaitingView(APIView):
    """The employee tells their captain "I'm at the pickup point, waiting" (or takes it back)."""
    permission_classes = [IsAuthenticated]

    def post(self, request, pickup_id):
        waiting = bool(request.data.get("waiting"))
        with transaction.atomic():
            try:
                pickup = PassengerAssignment.objects.select_for_update().get(
                    pk=pickup_id, employee__user=request.user, outing_vehicle__outing__is_deleted=False)
            except PassengerAssignment.DoesNotExist:
                return Response({"detail": "This pickup is not yours."}, status=404)
            if waiting and pickup.pickup_status != PassengerAssignment.PickupStatus.WAITING:
                return Response({"detail": "You are already picked up."}, status=400)
            pickup.passenger_waiting_since = timezone.now() if waiting else None
            pickup.save(update_fields=["passenger_waiting_since"])
        _broadcast_pickups_changed(pickup.outing_vehicle_id)
        return Response({"id": pickup.pk, "passenger_waiting_since": pickup.passenger_waiting_since})


class RouteOrderSerializer(serializers.Serializer):
    class Stop(serializers.Serializer):
        pickup_id = serializers.IntegerField()
        order = serializers.IntegerField(min_value=1, max_value=50)
        eta_minutes = serializers.FloatField(min_value=0, max_value=1440)
        distance_km = serializers.FloatField(min_value=0, max_value=2000)

    outing_vehicle = serializers.IntegerField()
    stops = Stop(many=True, max_length=50)


def _route_payload(pickup):
    return {
        "pickup_id": pickup.pk, "route_order": pickup.route_order,
        "route_eta_minutes": pickup.route_eta_minutes, "route_distance_km": pickup.route_distance_km,
        "route_updated_at": pickup.route_updated_at,
    }


class RouteOrderView(APIView):
    """The driver's phone sends the suggested pickup order; employees get it live."""
    permission_classes = [IsAuthenticated, IsDriver]

    def post(self, request):
        serializer = RouteOrderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            assignment = OutingVehicle.objects.get(pk=data["outing_vehicle"], driver__user=request.user, outing__is_deleted=False)
        except OutingVehicle.DoesNotExist:
            return Response({"detail": "Car not found for this captain."}, status=404)
        stops = {stop["pickup_id"]: stop for stop in data["stops"]}
        now = timezone.now()
        with transaction.atomic():
            pickups = list(PassengerAssignment.objects.select_for_update().filter(outing_vehicle=assignment))
            for pickup in pickups:
                stop = stops.get(pickup.pk)
                pickup.route_order = stop["order"] if stop else None
                pickup.route_eta_minutes = stop["eta_minutes"] if stop else None
                pickup.route_distance_km = stop["distance_km"] if stop else None
                pickup.route_updated_at = now if stop else None
            PassengerAssignment.objects.bulk_update(pickups, ["route_order", "route_eta_minutes", "route_distance_km", "route_updated_at"])
        payload = _json_safe({"outing_vehicle": assignment.pk, "stops": [_route_payload(pickup) for pickup in pickups]})
        channel_layer = get_channel_layer()
        if channel_layer:
            async_to_sync(channel_layer.group_send)(f"trip_{assignment.pk}", {"type": "route.update", "route": payload})
        return Response(payload)

