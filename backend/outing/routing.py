from django.urls import path

from .consumers import OutingLocationConsumer

websocket_urlpatterns = [
    path("ws/outings/<int:outing_id>/", OutingLocationConsumer.as_asgi()),
]
