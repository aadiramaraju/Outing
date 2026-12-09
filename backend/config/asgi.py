import os
from django.core.asgi import get_asgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
django_asgi_app = get_asgi_application()

from channels.routing import ProtocolTypeRouter, URLRouter
from channels.security.websocket import OriginValidator
from django.conf import settings

from outing.routing import websocket_urlpatterns
from outing.websocket_auth import JwtAuthMiddleware

application = ProtocolTypeRouter({
    "http": django_asgi_app,
    # The app is served from a different domain (for example Vercel), so accept websockets
    # from this server's own hosts and from the frontend origins listed for CORS.
    "websocket": OriginValidator(
        JwtAuthMiddleware(URLRouter(websocket_urlpatterns)),
        ["*"] if settings.DEBUG else [*settings.ALLOWED_HOSTS, *settings.CORS_ALLOWED_ORIGINS],
    ),
})
