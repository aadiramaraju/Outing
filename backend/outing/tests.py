from datetime import date, timedelta

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APITestCase
from channels.db import database_sync_to_async
from channels.layers import get_channel_layer
from channels.testing import WebsocketCommunicator
from config.asgi import application
from rest_framework_simplejwt.tokens import RefreshToken

from .models import Driver, Employee, Outing, OutingVehicle, PassengerAssignment, TripTracking, Vehicle, VehicleLatestLocation

User = get_user_model()


class AuthenticationAndMyOutingTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_user(
            username="outing-admin", email="admin@example.com", password="SafePass123!", role="admin"
        )
        self.driver_user = User.objects.create_user(
            username="driver.one", email="driver@example.com", password="SafePass123!", role="driver",
            first_name="Dara", last_name="Driver",
        )
        self.driver = Driver.objects.create(user=self.driver_user, license_number="LIC-001")
        self.employee_user = User.objects.create_user(
            username="employee.one", email="employee@example.com", password="SafePass123!", role="employee",
            first_name="Evan", last_name="Employee",
        )
        self.employee = Employee.objects.create(user=self.employee_user, employee_id="EMP-001")
        self.outing = Outing.objects.create(
            name="Team Day", date=date.today(), destination="Park", departure_location="Office",
            departure_time=timezone.now() + timedelta(hours=1),
            expected_return_time=timezone.now() + timedelta(hours=8), created_by=self.admin, status="scheduled",
        )
        vehicle = Vehicle.objects.create(registration_number="KA01AB1234", vehicle_type="Van", seat_capacity=4)
        trip = OutingVehicle.objects.create(outing=self.outing, vehicle=vehicle, driver=self.driver)
        self.outing_vehicle = trip
        self.pickup = PassengerAssignment.objects.create(
            outing_vehicle=trip, employee=self.employee, pickup_address="Private address",
            pickup_latitude="12.971600", pickup_longitude="77.594600",
            pickup_time=timezone.now() + timedelta(minutes=30),
        )

    def test_silent_car_is_switched_off_and_driver_can_switch_back_on(self):
        trip = TripTracking.objects.create(outing_vehicle=self.outing_vehicle, status="active",
                                           started_at=timezone.now() - timedelta(hours=2))
        location = VehicleLatestLocation.objects.create(
            trip=trip, latitude="12.971600", longitude="77.594600", accuracy_meters=10,
            recorded_at=timezone.now() - timedelta(hours=1),
        )
        VehicleLatestLocation.objects.filter(pk=location.pk).update(received_at=timezone.now() - timedelta(hours=1))
        self.client.force_authenticate(self.admin)
        response = self.client.get("/api/tracking/latest/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data[0]["status"], "not_started")
        trip.refresh_from_db()
        self.assertEqual(trip.status, "not_started")

        # A car heard from recently stays on.
        self.client.force_authenticate(self.driver_user)
        self.assertEqual(self.client.post("/api/tracking/start/", {"outing_vehicle": self.outing_vehicle.id}, format="json").status_code, 200)
        self.client.post("/api/tracking/location/", {
            "outing_vehicle": self.outing_vehicle.id, "latitude": "12.972000", "longitude": "77.595000",
            "accuracy_meters": 8, "recorded_at": timezone.now().isoformat(),
        }, format="json")
        self.client.get("/api/tracking/latest/")
        trip.refresh_from_db()
        self.assertEqual(trip.status, "active")

    def test_car_parked_for_an_hour_is_switched_off_until_driver_turns_it_on(self):
        self.client.force_authenticate(self.driver_user)
        vehicle_id = self.outing_vehicle.id
        fix = lambda lat: {"outing_vehicle": vehicle_id, "latitude": lat, "longitude": "77.595000",
                           "accuracy_meters": 8, "recorded_at": timezone.now().isoformat()}
        self.assertEqual(self.client.post("/api/tracking/start/", {"outing_vehicle": vehicle_id}, format="json").status_code, 200)
        self.assertEqual(self.client.post("/api/tracking/location/", fix("12.972000"), format="json").status_code, 202)
        # Pretend the car last really moved 2 hours ago; a fix 50 m away is still "not moved".
        VehicleLatestLocation.objects.filter(trip__outing_vehicle=self.outing_vehicle).update(moved_at=timezone.now() - timedelta(hours=2))
        response = self.client.post("/api/tracking/location/", fix("12.972400"), format="json")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["code"], "parked")
        trip = TripTracking.objects.get(outing_vehicle=self.outing_vehicle)
        self.assertEqual((trip.status, trip.off_reason), ("not_started", "parked"))
        # Further fixes are refused until the driver turns location on again.
        self.assertEqual(self.client.post("/api/tracking/location/", fix("12.972400"), format="json").data["code"], "parked")
        self.assertEqual(self.client.post("/api/tracking/start/", {"outing_vehicle": vehicle_id}, format="json").status_code, 200)
        self.assertEqual(self.client.post("/api/tracking/location/", fix("12.972400"), format="json").status_code, 202)
        # Moving more than 150 m resets the clock.
        VehicleLatestLocation.objects.filter(trip=trip).update(moved_at=timezone.now() - timedelta(minutes=59))
        self.assertEqual(self.client.post("/api/tracking/location/", fix("12.980000"), format="json").status_code, 202)
        self.assertGreater(VehicleLatestLocation.objects.get(trip=trip).moved_at, timezone.now() - timedelta(minutes=1))

    def test_superuser_setup_receives_admin_role(self):
        superuser = User.objects.create_superuser(
            username="root-admin", email="root@example.com", password="SafePass123!"
        )
        self.assertEqual(superuser.role, "admin")

    def test_login_accepts_employee_id_and_returns_role_claim(self):
        response = self.client.post("/api/auth/login/", {
            "identifier": "EMP-001", "password": "SafePass123!",
        }, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["user"]["role"], "employee")
        self.assertIn("access", response.data)
        self.assertIn("refresh", response.data)

    def test_employee_gets_only_assigned_outing_and_own_pickup(self):
        self.client.force_authenticate(self.employee_user)
        response = self.client.get("/api/assignments/my-outing/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data), 1)
        self.assertEqual(response.data[0]["outing"]["id"], self.outing.id)
        passenger = response.data[0]["passengers"][0]
        self.assertEqual(passenger["pickup_address"], "Private address")
        self.assertEqual(response.data[0]["my_pickup"]["pickup_address"], "Private address")

    def test_employee_only_receives_own_pickup_address(self):
        other_user = User.objects.create_user(
            username="employee.same-car", email="same-car@example.com", password="SafePass123!", role="employee"
        )
        other_employee = Employee.objects.create(user=other_user, employee_id="EMP-SAME-CAR")
        PassengerAssignment.objects.create(
            outing_vehicle=self.outing_vehicle, employee=other_employee, pickup_address="Other private address",
            pickup_latitude="12.900000", pickup_longitude="77.500000",
            pickup_time=timezone.now() + timedelta(minutes=45),
        )
        self.client.force_authenticate(self.employee_user)
        response = self.client.get("/api/assignments/my-outing/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data[0]["my_pickup"]["pickup_address"], "Private address")
        other_passenger = next(row for row in response.data[0]["passengers"] if row["name"] == "employee.same-car")
        self.assertNotIn("pickup_address", other_passenger)

    def test_admin_without_a_seat_sees_no_rides(self):
        # Admins may ride in a car too; one who is not a passenger simply has no rides.
        self.client.force_authenticate(self.admin)
        response = self.client.get("/api/assignments/my-outing/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, [])

    def test_non_admin_cannot_list_employee_records(self):
        self.client.force_authenticate(self.employee_user)
        response = self.client.get("/api/employees/")
        self.assertEqual(response.status_code, 403)

    def test_admin_can_create_employee_with_hashed_password(self):
        self.client.force_authenticate(self.admin)
        response = self.client.post("/api/employees/", {
            "employee_id": "EMP-002", "department": "Operations", "phone": "555-0100",
            "username": "employee.two", "email": "employee2@example.com", "password": "AnotherSafe123!",
            "first_name": "Terry", "last_name": "Two",
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        created = User.objects.get(username="employee.two")
        self.assertTrue(created.check_password("AnotherSafe123!"))
        self.assertEqual(created.role, "employee")

    def test_passenger_assignment_rejects_over_capacity(self):
        self.client.force_authenticate(self.admin)
        outing_vehicle = OutingVehicle.objects.get(outing=self.outing)
        outing_vehicle.vehicle.seat_capacity = 1
        outing_vehicle.vehicle.save(update_fields=["seat_capacity"])
        other_user = User.objects.create_user(
            username="employee.two", email="employee2@example.com", password="SafePass123!", role="employee"
        )
        other = Employee.objects.create(user=other_user, employee_id="EMP-002")
        response = self.client.post("/api/assignments/passenger/", {
            "outing_vehicle": outing_vehicle.pk, "employee": other.pk,
            "pickup_address": "Second address", "pickup_latitude": "12.900000",
            "pickup_longitude": "77.500000", "pickup_time": timezone.now().isoformat(),
        }, format="json")
        self.assertEqual(response.status_code, 400)

    def test_passenger_cannot_be_added_after_trip_starts(self):
        other_user = User.objects.create_user(
            username="employee.late", email="employee.late@example.com", password="SafePass123!", role="employee"
        )
        other_employee = Employee.objects.create(user=other_user, employee_id="EMP-LATE")
        self.client.force_authenticate(self.driver_user)
        self.client.post("/api/tracking/start/", {"outing_vehicle": self.outing_vehicle.pk}, format="json")
        self.client.force_authenticate(self.admin)
        response = self.client.post("/api/assignments/passenger/", {
            "outing_vehicle": self.outing_vehicle.pk, "employee": other_employee.pk,
            "pickup_address": "Late pickup", "pickup_latitude": "12.900000",
            "pickup_longitude": "77.500000", "pickup_time": timezone.now().isoformat(),
        }, format="json")
        self.assertEqual(response.status_code, 400)

    def test_driver_must_explicitly_start_before_location_posts(self):
        outing_vehicle = OutingVehicle.objects.get(outing=self.outing)
        self.client.force_authenticate(self.driver_user)
        update = {
            "outing_vehicle": outing_vehicle.pk, "latitude": "12.971600", "longitude": "77.594600",
            "accuracy_meters": 8.5, "recorded_at": timezone.now().isoformat(),
        }
        before_start = self.client.post("/api/tracking/location/", update, format="json")
        self.assertEqual(before_start.status_code, 409)
        start = self.client.post("/api/tracking/start/", {"outing_vehicle": outing_vehicle.pk}, format="json")
        self.assertEqual(start.status_code, 200)
        self.assertEqual(start.data["status"], "active")
        accepted = self.client.post("/api/tracking/location/", update, format="json")
        self.assertEqual(accepted.status_code, 202, accepted.data)

    def test_driver_cannot_start_another_drivers_trip(self):
        other_driver_user = User.objects.create_user(
            username="driver.two", email="driver2@example.com", password="SafePass123!", role="driver"
        )
        other_driver = Driver.objects.create(user=other_driver_user, license_number="LIC-002")
        other_vehicle = Vehicle.objects.create(registration_number="KA02CD5678", vehicle_type="Car", seat_capacity=4)
        other_assignment = OutingVehicle.objects.create(
            outing=self.outing, vehicle=other_vehicle, driver=other_driver
        )
        self.client.force_authenticate(self.driver_user)
        response = self.client.post("/api/tracking/start/", {
            "outing_vehicle": other_assignment.pk,
        }, format="json")
        self.assertEqual(response.status_code, 400)

    def test_employee_cannot_start_trip(self):
        outing_vehicle = OutingVehicle.objects.get(outing=self.outing)
        self.client.force_authenticate(self.employee_user)
        response = self.client.post("/api/tracking/start/", {
            "outing_vehicle": outing_vehicle.pk,
        }, format="json")
        self.assertEqual(response.status_code, 403)

    def test_driver_cannot_start_a_second_trip_while_one_is_active(self):
        first = OutingVehicle.objects.get(outing=self.outing)
        second_outing = Outing.objects.create(
            name="Next Day", date=date.today(), destination="Museum", departure_location="Office",
            departure_time=timezone.now() + timedelta(days=1),
            expected_return_time=timezone.now() + timedelta(days=1, hours=8), created_by=self.admin, status="scheduled",
        )
        second_vehicle = Vehicle.objects.create(
            registration_number="KA03EF9012", vehicle_type="Van", seat_capacity=4
        )
        second = OutingVehicle.objects.create(
            outing=second_outing, vehicle=second_vehicle, driver=self.driver
        )
        self.client.force_authenticate(self.driver_user)
        first_response = self.client.post("/api/tracking/start/", {"outing_vehicle": first.pk}, format="json")
        self.assertEqual(first_response.status_code, 200)
        second_response = self.client.post("/api/tracking/start/", {"outing_vehicle": second.pk}, format="json")
        self.assertEqual(second_response.status_code, 409)

    def test_driver_can_change_pickup_status_any_time(self):
        self.client.force_authenticate(self.driver_user)
        path = f"/api/pickups/{self.pickup.pk}/status/"
        response = self.client.patch(path, {"status": "picked_up"}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["pickup_status"], "picked_up")
        # A mistake can be corrected, including back to waiting.
        undo = self.client.patch(path, {"status": "waiting"}, format="json")
        self.assertEqual(undo.status_code, 200)
        self.assertEqual(undo.data["pickup_status"], "waiting")
        other = self.client.patch(path, {"status": "not_available"}, format="json")
        self.assertEqual(other.data["pickup_status"], "not_available")
        invalid = self.client.patch(path, {"status": "lost"}, format="json")
        self.assertEqual(invalid.status_code, 400)

    def test_driver_cannot_update_another_drivers_passenger_pickup(self):
        other_driver_user = User.objects.create_user(
            username="driver.other", email="driver.other@example.com", password="SafePass123!", role="driver"
        )
        Driver.objects.create(user=other_driver_user, license_number="LIC-OTHER")
        self.client.force_authenticate(other_driver_user)
        response = self.client.patch(
            f"/api/pickups/{self.pickup.pk}/status/", {"status": "picked_up"}, format="json"
        )
        self.assertEqual(response.status_code, 404)

    def test_employee_can_read_assigned_vehicle_latest_location(self):
        outing_vehicle = OutingVehicle.objects.get(outing=self.outing)
        self.client.force_authenticate(self.driver_user)
        self.client.post("/api/tracking/start/", {"outing_vehicle": outing_vehicle.pk}, format="json")
        self.client.post("/api/tracking/location/", {
            "outing_vehicle": outing_vehicle.pk, "latitude": "12.971600", "longitude": "77.594600",
            "accuracy_meters": 5, "recorded_at": timezone.now().isoformat(),
        }, format="json")
        self.client.force_authenticate(self.employee_user)
        response = self.client.get("/api/tracking/latest/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data[0]["vehicle"], "KA01AB1234")

    def test_employee_map_feed_excludes_other_cars_on_same_outing(self):
        other_driver_user = User.objects.create_user(
            username="driver.map-other", email="driver.map-other@example.com",
            password="SafePass123!", role="driver",
        )
        other_driver = Driver.objects.create(user=other_driver_user, license_number="LIC-MAP-OTHER")
        other_employee_user = User.objects.create_user(
            username="employee.map-other", email="employee.map-other@example.com",
            password="SafePass123!", role="employee",
        )
        other_employee = Employee.objects.create(user=other_employee_user, employee_id="EMP-MAP-OTHER")
        other_vehicle = Vehicle.objects.create(
            registration_number="KA04GH3456", vehicle_type="Car", seat_capacity=4
        )
        other_assignment = OutingVehicle.objects.create(
            outing=self.outing, vehicle=other_vehicle, driver=other_driver
        )
        TripTracking.objects.create(outing_vehicle=self.outing_vehicle)
        TripTracking.objects.create(outing_vehicle=other_assignment)
        self.client.force_authenticate(self.employee_user)
        response = self.client.get("/api/tracking/latest/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row["outing_vehicle"] for row in response.data], [self.outing_vehicle.pk])

    async def test_websocket_rejects_missing_and_unassigned_users(self):
        headers = [(b"host", b"localhost"), (b"origin", b"http://localhost")]
        communicator = WebsocketCommunicator(
            application, f"/ws/outings/{self.outing.pk}/", headers=headers
        )
        connected, close_code = await communicator.connect()
        self.assertFalse(connected)
        self.assertEqual(close_code, 4401)

        other_user = await database_sync_to_async(User.objects.create_user)(
            username="outsider", email="outsider@example.com", password="SafePass123!", role="employee"
        )
        await database_sync_to_async(Employee.objects.create)(user=other_user, employee_id="EMP-OUT")
        token = await database_sync_to_async(lambda: str(RefreshToken.for_user(other_user).access_token))()
        communicator = WebsocketCommunicator(
            application, f"/ws/outings/{self.outing.pk}/?access_token={token}", headers=headers
        )
        connected, close_code = await communicator.connect()
        self.assertFalse(connected)
        self.assertEqual(close_code, 4403)

    async def test_assigned_employee_receives_initial_only_assigned_vehicle(self):
        token = await database_sync_to_async(
            lambda: str(RefreshToken.for_user(self.employee_user).access_token)
        )()
        communicator = WebsocketCommunicator(
            application, f"/ws/outings/{self.outing.pk}/?access_token={token}",
            headers=[(b"host", b"localhost"), (b"origin", b"http://localhost")]
        )
        connected, _ = await communicator.connect()
        self.assertTrue(connected)
        initial = await communicator.receive_json_from()
        self.assertEqual(initial["type"], "initial_locations")
        self.assertEqual(initial["locations"], [])
        await get_channel_layer().group_send(
            f"trip_{self.outing_vehicle.pk}",
            {"type": "vehicle.location", "location": {"latitude": "12.9", "longitude": "77.5"}},
        )
        update = await communicator.receive_json_from()
        self.assertEqual(update["type"], "location")
        self.assertEqual(update["location"]["latitude"], "12.9")
        unrelated_trip_id = self.outing_vehicle.pk + 10000
        await get_channel_layer().group_send(
            f"trip_{unrelated_trip_id}",
            {"type": "vehicle.location", "location": {"latitude": "0", "longitude": "0"}},
        )
        self.assertTrue(await communicator.receive_nothing(timeout=0.05))
        await communicator.disconnect()

    def test_logout_blacklists_own_refresh_token(self):
        login = self.client.post("/api/auth/login/", {
            "identifier": "employee@example.com", "password": "SafePass123!",
        }, format="json")
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {login.data['access']}")
        logout = self.client.post("/api/auth/logout/", {"refresh": login.data["refresh"]}, format="json")
        self.assertEqual(logout.status_code, 204)
        refresh = self.client.post("/api/auth/refresh/", {"refresh": login.data["refresh"]}, format="json")
        self.assertEqual(refresh.status_code, 401)


class SelectedCarsTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_user(
            username="selected-admin", email="selected-admin@example.com", password="SafePass123!", role="admin"
        )
        self.driver_user = User.objects.create_user(
            username="selected-driver", email="selected-driver@example.com", password="SafePass123!", role="driver"
        )
        self.driver = Driver.objects.create(user=self.driver_user, license_number="LIC-SELECTED")
        self.selected_car = Vehicle.objects.create(
            registration_number="TS09SEL001", name="Selected Car", vehicle_type="Car", seat_capacity=5
        )
        self.other_car = Vehicle.objects.create(
            registration_number="TS09OTH001", name="Other Car", vehicle_type="Car", seat_capacity=5
        )
        self.client.force_authenticate(self.admin)

    def test_outing_saves_selected_cars_even_before_assignment(self):
        response = self.client.post("/api/outings/", {
            "name": "Selected Cars Day", "date": date.today().isoformat(), "destination": "Park",
            "vehicles": [self.selected_car.id],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["vehicles"], [self.selected_car.id])
        outing = Outing.objects.get(pk=response.data["id"])
        self.assertEqual(list(outing.vehicles.values_list("id", flat=True)), [self.selected_car.id])

    def test_unselected_car_cannot_be_assigned_but_selected_car_can(self):
        outing = Outing.objects.create(name="Trip", date=date.today(), created_by=self.admin)
        outing.vehicles.add(self.selected_car)
        rejected = self.client.post("/api/assignments/vehicle/", {
            "outing": outing.id, "vehicle": self.other_car.id, "driver": self.driver.id,
        }, format="json")
        self.assertEqual(rejected.status_code, 400, rejected.data)
        accepted = self.client.post("/api/assignments/vehicle/", {
            "outing": outing.id, "vehicle": self.selected_car.id, "driver": self.driver.id,
        }, format="json")
        self.assertEqual(accepted.status_code, 201, accepted.data)
