import asyncio
import json
import time

from django.db.models import Q
from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.core.serializers.json import DjangoJSONEncoder

from .models import OutingVehicle, PassengerAssignment, TripTracking
from .views import _location_payload


class OutingLocationConsumer(AsyncJsonWebsocketConsumer):
    @classmethod
    async def encode_json(cls, content):
        # Payloads contain datetimes (recorded_at, started_at, ...).
        return json.dumps(content, cls=DjangoJSONEncoder)

    async def connect(self):
        user = self.scope.get("user")
        if not user or not user.is_authenticated:
            await self.close(code=4401)
            return
        allowed, assignment_ids = await self._authorized_assignments(user.pk, user.role, self.scope["url_route"]["kwargs"]["outing_id"])
        if not allowed:
            await self.close(code=4403)
            return
        self.groups_for_connection = [f"trip_{pk}" for pk in assignment_ids]
        for group_name in self.groups_for_connection:
            await self.channel_layer.group_add(group_name, self.channel_name)
        await self.accept()
        expiry = self.scope.get("jwt_exp")
        if expiry:
            self.token_expiry_task = asyncio.create_task(self._close_at_expiry(expiry))
        initial = await self._initial_locations(assignment_ids)
        await self.send_json({"type": "initial_locations", "locations": initial})

    async def disconnect(self, close_code):
        expiry_task = getattr(self, "token_expiry_task", None)
        if expiry_task:
            expiry_task.cancel()
        for group_name in getattr(self, "groups_for_connection", []):
            await self.channel_layer.group_discard(group_name, self.channel_name)

    async def _close_at_expiry(self, expiry):
        await asyncio.sleep(max(0, expiry - time.time()))
        await self.close(code=4401)

    async def receive_json(self, content, **kwargs):
        # Clients subscribe and receive; trip controls and GPS writes remain REST endpoints.
        await self.send_json({"type": "error", "detail": "This socket is read only."})

    async def vehicle_location(self, event):
        await self.send_json({"type": "location", "location": event["location"]})

    async def pickup_status(self, event):
        await self.send_json({"type": "pickup", "pickup": event["pickup"]})

    async def pickups_changed(self, event):
        await self.send_json({"type": "pickups_changed", "outing_vehicle": event["outing_vehicle"]})

    async def route_update(self, event):
        await self.send_json({"type": "route", "route": event["route"]})

    @database_sync_to_async
    def _authorized_assignments(self, user_id, role, outing_id):
        assignments = OutingVehicle.objects.filter(outing_id=outing_id, outing__is_deleted=False)
        if role == "admin":
            pass
        elif role in ("driver", "employee"):
            # Cars this person is captain of, or rides in.
            assignments = assignments.filter(
                Q(driver__user_id=user_id, driver__is_active=True)
                | Q(passengers__employee__user_id=user_id, passengers__employee__is_active=True)
            )
        else:
            return False, []
        ids = list(assignments.values_list("id", flat=True).distinct())
        return bool(ids), ids

    @database_sync_to_async
    def _initial_locations(self, assignment_ids):
        trips = TripTracking.objects.filter(
            outing_vehicle_id__in=assignment_ids
        ).select_related("outing_vehicle__outing", "outing_vehicle__vehicle", "outing_vehicle__driver__user", "latest_location")
        return [_location_payload(trip) for trip in trips]

