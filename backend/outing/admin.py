from django.contrib import admin
from django.contrib.auth.admin import UserAdmin

from .models import (
    Employee,
    Notification,
    Outing,
    OutingVehicle,
    PassengerAssignment,
    TripTracking,
    User,
    Vehicle,
    VehicleLatestLocation,
    VehicleLocation,
)


@admin.register(User)
class OutingUserAdmin(UserAdmin):
    list_display = ("username", "email", "first_name", "last_name", "role", "is_staff", "is_active")
    list_filter = ("role", "is_staff", "is_active", "is_superuser")
    fieldsets = UserAdmin.fieldsets + (("OutingMate", {"fields": ("role",)}),)
    add_fieldsets = UserAdmin.add_fieldsets + (("OutingMate", {"fields": ("email", "role")}),)


admin.site.register([
    Employee,
    Vehicle,
    Outing,
    OutingVehicle,
    PassengerAssignment,
    TripTracking,
    VehicleLatestLocation,
    VehicleLocation,
    Notification,
])
