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
    required_role = "driver"


class IsEmployee(HasRole):
    required_role = "employee"


class IsDriverOrAdmin(HasRole):
    required_role = None

    def has_permission(self, request, view):
        return bool(
            request.user and request.user.is_authenticated and request.user.is_active
            and request.user.role in {"driver", "admin"}
        )
