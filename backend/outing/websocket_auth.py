from urllib.parse import parse_qs

from channels.db import database_sync_to_async
from django.contrib.auth import get_user_model
from django.contrib.auth.models import AnonymousUser
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import UntypedToken


@database_sync_to_async
def _get_user(payload):
    user_id = payload.get("user_id")
    if not user_id:
        return AnonymousUser()
    User = get_user_model()
    try:
        user = User.objects.get(pk=user_id, is_active=True)
    except User.DoesNotExist:
        return AnonymousUser()
    if user.role == "employee":
        profile = getattr(user, "employee_profile", None)
        if profile is None or not profile.is_active:
            return AnonymousUser()
    elif user.role == "driver":
        profile = getattr(user, "driver_profile", None)
        if profile is None or not profile.is_active:
            return AnonymousUser()
    elif user.role != "admin":
        return AnonymousUser()
    return user


class JwtAuthMiddleware:
    """Authenticate browser WebSockets using a short lived JWT access token."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        query = parse_qs(scope.get("query_string", b"").decode("utf-8"))
        raw_token = query.get("access_token", [""])[0]
        scope = dict(scope)
        scope["user"] = AnonymousUser()
        scope["jwt_exp"] = None
        if raw_token:
            try:
                token = UntypedToken(raw_token)
                if token.get("token_type") == "access":
                    scope["user"] = await _get_user(token.payload)
                    scope["jwt_exp"] = token.get("exp")
            except (TokenError, TypeError, ValueError):
                pass
        return await self.app(scope, receive, send)
