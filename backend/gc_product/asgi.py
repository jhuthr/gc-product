import os

from dotenv import load_dotenv

# .env lives at the project root, two levels up from backend/gc_product/.
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), '.env'))
os.environ['DJANGO_SETTINGS_MODULE'] = 'gc_product.settings'

from django.conf import settings
from django.core.asgi import get_asgi_application

# Populates Django's app registry (django.setup()) as a side effect. Must run
# before importing anything that touches models — including, transitively,
# graphcore.transport.routing — or Django raises AppRegistryNotReady.
django_asgi_app = get_asgi_application()

from channels.routing import ProtocolTypeRouter, URLRouter
from graphcore.transport.routing import websocket_urlpatterns

from pathlib import Path
from graphcore.transport.agent_asgi import with_agent_frontend

_channels_application = ProtocolTypeRouter({
    'http': django_asgi_app,
    'websocket': URLRouter(websocket_urlpatterns),
})

application = with_agent_frontend(
    _channels_application, Path(__file__).resolve().parents[2] / 'apps',
    allowed_origins=settings.CORS_ALLOWED_ORIGINS,
)
