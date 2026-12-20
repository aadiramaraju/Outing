from django.contrib import admin
from django.http import JsonResponse
from django.urls import include, path
from rest_framework.routers import DefaultRouter
from outing.views import (
    DriverViewSet, EmployeeViewSet, LoginView, LogoutView, MyOutingView, OutingViewSet,
    LocationUpdateView, LatestLocationsView, OutingTrackingView, OutingVehicleViewSet,
    PassengerAssignmentViewSet, TokenRefreshView, TripPauseView, TripStartView, TripStopView, VehicleViewSet,
    MyPickupWaitingView, PickupStatusView, RouteOrderView,
)

router = DefaultRouter()
router.register("employees", EmployeeViewSet)
router.register("drivers", DriverViewSet)
router.register("vehicles", VehicleViewSet)
router.register("outings", OutingViewSet)
router.register("assignments/vehicle", OutingVehicleViewSet)
router.register("assignments/passenger", PassengerAssignmentViewSet)

def backend_status(request):
    """The backend has no web page; this shows it is up when the address is opened in a browser."""
    return JsonResponse({"service": "OutingMate backend", "status": "running", "app": "Open the OutingMate app to sign in."})


urlpatterns = [
    path("", backend_status, name="backend-status"),
    path("admin/", admin.site.urls),
    path("api/auth/login/", LoginView.as_view(), name="api-login"),
    path("api/auth/refresh/", TokenRefreshView.as_view(), name="api-token-refresh"),
    path("api/auth/logout/", LogoutView.as_view(), name="api-logout"),
    path("api/assignments/my-outing/", MyOutingView.as_view(), name="my-outing"),
    path("api/tracking/start/", TripStartView.as_view(), name="tracking-start"),
    path("api/tracking/location/", LocationUpdateView.as_view(), name="tracking-location"),
    path("api/tracking/stop/", TripStopView.as_view(), name="tracking-stop"),
    path("api/tracking/pause/", TripPauseView.as_view(), name="tracking-pause"),
    path("api/tracking/latest/", LatestLocationsView.as_view(), name="tracking-latest"),
    path("api/tracking/route/", RouteOrderView.as_view(), name="tracking-route"),
    path("api/tracking/outing/<int:outing_id>/", OutingTrackingView.as_view(), name="tracking-outing"),
    path("api/pickups/<int:pickup_id>/status/", PickupStatusView.as_view(), name="pickup-status"),
    path("api/pickups/<int:pickup_id>/waiting/", MyPickupWaitingView.as_view(), name="pickup-waiting"),
    path("api/", include(router.urls)),
]
