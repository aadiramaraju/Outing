from rest_framework.permissions import BasePermission


class HasRole(BasePermission):
    """Base for role permissions. Set required_role on a concrete subclass."""
    required_role = None

    def has_permission(self, request, view):
        return bool(
            request.user and request.user.is_authenticated
            and request.user.is_active
            and request.user.role == self.required_role
        )


class IsAdmin(HasRole):
    required_role = "admin"


class IsDriver(HasRole):
    """Captain actions. Any active employee can be a captain: access comes from having a captain profile,
    and each view still only touches cars where this user is the captain."""
    required_role = "driver"

    def has_permission(self, request, view):
        user = request.user
        if not (user and user.is_authenticated and user.is_active):
            return False
        profile = getattr(user, "driver_profile", None)
        return user.role == "driver" or bool(profile and profile.is_active)


class IsEmployee(HasRole):
    required_role = "employee"


class IsDriverOrAdmin(HasRole):
    required_role = None

    def has_permission(self, request, view):
        return bool(
            request.user and request.user.is_authenticated and request.user.is_active
            and request.user.role in {"driver", "admin"}
        )
