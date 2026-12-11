"""`manage.py sandbox_proxy`: serve the preview proxy (sandbox/proxy)."""
import logging
import os
from urllib.parse import urlsplit

from aiohttp import web
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from graphcore.public.background import graph_api

from sandbox import conf
from sandbox.proxy import tokens
from sandbox.proxy.app import MAX_HEADER, Config, make_app


class Command(BaseCommand):
    help = "Serve the sandbox preview proxy: every host under SANDBOX_PREVIEW_DOMAIN."

    def add_arguments(self, parser):
        parser.add_argument('--host', default='0.0.0.0')
        parser.add_argument('--port', type=int, help="Default: the port in SANDBOX_PREVIEW_DOMAIN, else 8144")
        parser.add_argument(
            '--backend', help="The backend's own address as this process reaches it. Default: GRAPHCORE_PUBLIC_URL, "
                              "else http://127.0.0.1:$BACKEND_PORT")

    def handle(self, *args, **options):
        domain = conf.preview_domain()
        if not domain:
            raise CommandError("SANDBOX_PREVIEW_DOMAIN is not set")
        backend = (options['backend'] or getattr(settings, 'GRAPHCORE_PUBLIC_URL', '')
                   or f"http://127.0.0.1:{os.environ.get('BACKEND_PORT', '8000')}")
        config = Config(
            backend_id=graph_api().backend_id(), preview_domain=domain, scheme=conf.preview_scheme(),
            web_origins=tuple(conf.web_origins()), web_url=str(getattr(settings, 'GRAPHCORE_WEB_URL', '')).rstrip('/'),
            key=tokens.signing_key(settings.SECRET_KEY), backend_url=backend.rstrip('/'),
        )
        port = options['port'] or urlsplit(f'//{domain}').port or 8144
        logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(name)s %(message)s')
        self.stdout.write(f"Sandbox proxy for *.{domain} on {options['host']}:{port}, backend {config.backend_url}")
        # No access log: request lines carry tickets.
        web.run_app(
            make_app(config), host=options['host'], port=port, access_log=None, print=None,
            max_line_size=MAX_HEADER, max_field_size=MAX_HEADER,
        )
