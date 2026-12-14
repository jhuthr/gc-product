"""The app's settings, read at call time so a test may override them, and the
one clock every part of the app reads."""
from __future__ import annotations

import os
import re
import tempfile
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import urlsplit

from django.conf import settings
from django.core import checks

from sandbox import images as builds

PROVIDER_NAMES = ('daytona', 'fake')

# Minutes. The floor is the longest a caller waits on a run, so a waited run never outlives the idle window.
MIN_STOP_AFTER = 10
DEFAULT_STOP_AFTER = 10
MAX_STOP_AFTER = 24 * 60
# Days.
DEFAULT_KEEP_SAVED_FOR = 14
DEFAULT_MAX_KEEP_SAVED_FOR = 30

MAX_PORTS = 20
# The base image's own ports (PROTOCOL.md) and the provider's: never a preview link.
RESERVED_PORTS = frozenset({22, 2280, 2281, 7780, 7781, 7782, 7783, 7784, 8931, 9222, 22220})

# The provider deletes a machine this long after it was created or last renewed.
MACHINE_LIFETIME = timedelta(hours=24)
RENEW_BELOW = timedelta(hours=12)
HEARTBEAT_EVERY = timedelta(minutes=1)
# Activity this recent, as the machine reports it, is use since about the last pass.
RECENT_ACTIVITY = timedelta(seconds=90)
PASS_EVERY = 30

# Seconds. The longest `hold: true` keeps a sandbox on, from the run's start: then the hold is released and the
# run carries on without keeping the sandbox on. SANDBOX_HOLD_MAX_SECONDS overrides it.
DEFAULT_HOLD_MAX_SECONDS = 30 * 60
MAX_HOLD_MAX_SECONDS = 24 * 60 * 60

RUN_WAIT_MAX = 600
RUN_WAIT_STEP = 25
OUTPUT_TAIL_BYTES = 16 * 1024
# A run's log as `ReadLog` returns it.
LOG_LINES = 200
LOG_LINES_MAX = 2000
LOG_MAX_CHARS = 64 * 1024

_HOST = re.compile(r'^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:\d{1,5})?$')


_NAME = re.compile(r'[a-z0-9][a-z0-9_-]{0,63}')


@dataclass(frozen=True)
class Image:
    """What a sandbox runs, by the name people pick it by. `build` is the app's own image (a directory of
    apps/sandbox/image), whose name at the provider is `image`, named by its content."""
    name: str
    image: str
    build: Optional[str] = None


@dataclass(frozen=True)
class Size:
    """How big a sandbox is, fixed at create: its machine boots with exactly this and never more."""
    name: str
    vcpu: int
    memory_gib: int
    disk_gib: int

    @property
    def line(self) -> str:
        return f"{self.vcpu} vCPU, {self.memory_gib} GB memory, {self.disk_gib} GB disk"


def now() -> datetime:
    return datetime.now(timezone.utc)


def providers() -> dict[str, dict]:
    """`SANDBOX_PROVIDERS`: each provider the deployment uses, with its settings (`region`)."""
    return dict(getattr(settings, 'SANDBOX_PROVIDERS', None) or {})


def provider_settings(name: str) -> dict:
    return dict(providers().get(name) or {})


def provider_key(name: str) -> Optional[str]:
    """`<PROVIDER>_API_KEY`, for the deployment's own project at that provider."""
    setting = f'{name.upper()}_API_KEY'
    return getattr(settings, setting, None) or os.environ.get(setting) or None


def default_provider() -> Optional[str]:
    """The first of `SANDBOX_PROVIDERS`: where sandboxes are made and secrets stored."""
    return next(iter(providers()), None)


def images() -> dict[str, Image]:
    """`SANDBOX_IMAGES`, in the order the settings give them. Each names its image at the provider (`image`),
    or the app's own image it runs (`build`), named by its content (`sandbox.images.name`)."""
    configured = getattr(settings, 'SANDBOX_IMAGES', None) or {}
    return {
        name: Image(name=name, image=entry.get('image') or builds.name(entry['build']), build=entry.get('build'))
        for name, entry in configured.items()
    }


def sizes() -> dict[str, Size]:
    """`SANDBOX_SIZES`, in the order the settings give them."""
    configured = getattr(settings, 'SANDBOX_SIZES', None) or {}
    return {
        name: Size(name=name, vcpu=int(entry['vcpu']), memory_gib=int(entry['memory_gib']),
                   disk_gib=int(entry['disk_gib']))
        for name, entry in configured.items()
    }


def default_image() -> Optional[str]:
    """The first configured image: what `CreateSandbox` runs when none is named."""
    return next(iter(images()), None)


def default_size() -> Optional[str]:
    """The first configured size: what `CreateSandbox` makes when none is named."""
    return next(iter(sizes()), None)


def max_keep_saved_for() -> int:
    return int(getattr(settings, 'SANDBOX_MAX_KEEP_SAVED_FOR_DAYS', DEFAULT_MAX_KEEP_SAVED_FOR))


def hold_max() -> timedelta:
    """`SANDBOX_HOLD_MAX_SECONDS`: the longest a held run keeps its sandbox on, from when the run started."""
    return timedelta(seconds=int(getattr(settings, 'SANDBOX_HOLD_MAX_SECONDS', DEFAULT_HOLD_MAX_SECONDS)))


def span_text(seconds: float) -> str:
    """A length of time as the pages say it: whole minutes from two minutes up, else seconds."""
    seconds = max(0, int(seconds))
    if seconds >= 120 or (seconds and seconds % 60 == 0):
        minutes = seconds // 60
        return f"{minutes} minute" + ('' if minutes == 1 else 's')
    return f"{seconds} second" + ('' if seconds == 1 else 's')


def preview_domain() -> str:
    """`SANDBOX_PREVIEW_DOMAIN`: the proxy's own domain, with its port when it has one."""
    return str(getattr(settings, 'SANDBOX_PREVIEW_DOMAIN', '') or '').strip().lower()


def preview_scheme() -> str:
    host = preview_domain().partition(':')[0]
    return 'http' if host == 'localhost' or host.endswith('.localhost') else 'https'


def web_origins() -> list[str]:
    """The deployment's own web origins: who may hand a viewer to the proxy and frame its pages."""
    # GRAPHCORE_WEB_URL may carry the web app's base path; an origin has none.
    web = urlsplit(getattr(settings, 'GRAPHCORE_WEB_URL', '') or '')
    origins = [f'{web.scheme}://{web.netloc}' if web.netloc else '',
               *(getattr(settings, 'CORS_ALLOWED_ORIGINS', None) or [])]
    return list(dict.fromkeys(origin.rstrip('/') for origin in origins if origin))


def fake_state_path() -> str:
    """Where the `fake` provider keeps its machines: one file per database, so a
    stack's web process and worker share it."""
    configured = provider_settings('fake').get('state')
    if configured:
        return str(configured)
    database = str(settings.DATABASES['default'].get('NAME') or 'default')
    return os.path.join(tempfile.gettempdir(), f"gc-sandbox-fake-{re.sub(r'[^A-Za-z0-9_.-]', '_', database)}.json")


def check_settings(app_configs=None, **kwargs) -> list:
    """Refuse to load settings the app cannot run on."""
    errors = []
    configured_providers = getattr(settings, 'SANDBOX_PROVIDERS', None) or {}
    configured_images = getattr(settings, 'SANDBOX_IMAGES', None) or {}
    configured_sizes = getattr(settings, 'SANDBOX_SIZES', None) or {}
    if not all(isinstance(value, dict) for value in (configured_providers, configured_images, configured_sizes)):
        return [checks.Error('SANDBOX_PROVIDERS, SANDBOX_IMAGES and SANDBOX_SIZES must be dicts', id='sandbox.E001')]
    for name in configured_providers:
        if name not in PROVIDER_NAMES:
            errors.append(checks.Error(
                f"SANDBOX_PROVIDERS names {name!r}, which is not a provider this app ships "
                f"({', '.join(PROVIDER_NAMES)})", id='sandbox.E001',
            ))
    if (configured_images or configured_sizes) and not configured_providers:
        errors.append(checks.Error(
            "SANDBOX_IMAGES and SANDBOX_SIZES need a provider in SANDBOX_PROVIDERS to run on", id='sandbox.E001',
        ))
    if bool(configured_images) != bool(configured_sizes):
        errors.append(checks.Error(
            "SANDBOX_IMAGES and SANDBOX_SIZES are set together: a sandbox needs one of each", id='sandbox.E002',
        ))
    for setting, configured in (('SANDBOX_IMAGES', configured_images), ('SANDBOX_SIZES', configured_sizes)):
        for name in configured:
            if not isinstance(name, str) or not _NAME.fullmatch(name):
                errors.append(checks.Error(
                    f"{setting}: {name!r} is not a name (lowercase letters, digits, - and _)", id='sandbox.E002',
                ))
    for name, entry in configured_images.items():
        if not isinstance(entry, dict) or [bool(entry.get('image')), bool(entry.get('build'))].count(True) != 1 \
                or not isinstance(entry.get('image') or entry.get('build'), str):
            errors.append(checks.Error(
                f"SANDBOX_IMAGES[{name!r}] needs one of `image` (its name at the provider) or `build` "
                "(the app's image it runs)", id='sandbox.E002',
            ))
            continue
        if entry.get('build'):
            try:
                builds.name(entry['build'])
            except builds.NotAnImage as exc:
                errors.append(checks.Error(f"SANDBOX_IMAGES[{name!r}]: {exc}", id='sandbox.E002'))
    for name, entry in configured_sizes.items():
        if not isinstance(entry, dict):
            errors.append(checks.Error(
                f"SANDBOX_SIZES[{name!r}] needs `vcpu`, `memory_gib` and `disk_gib`", id='sandbox.E002',
            ))
            continue
        for field in ('vcpu', 'memory_gib', 'disk_gib'):
            value = entry.get(field)
            if not isinstance(value, int) or isinstance(value, bool) or value < 1:
                errors.append(checks.Error(
                    f"SANDBOX_SIZES[{name!r}][{field!r}] must be a whole number, at least 1", id='sandbox.E002',
                ))
        vcpu = entry.get('vcpu')
        if isinstance(vcpu, int) and not isinstance(vcpu, bool) and vcpu >= 1 and vcpu % 2:
            # Providers count cores, two vCPUs each.
            errors.append(checks.Error(
                f"SANDBOX_SIZES[{name!r}]['vcpu'] must be even: machines come in whole cores of 2 vCPUs",
                id='sandbox.E002',
            ))
    limit = getattr(settings, 'SANDBOX_MAX_KEEP_SAVED_FOR_DAYS', DEFAULT_MAX_KEEP_SAVED_FOR)
    if not isinstance(limit, int) or isinstance(limit, bool) or not DEFAULT_KEEP_SAVED_FOR <= limit <= 365:
        errors.append(checks.Error(
            f"SANDBOX_MAX_KEEP_SAVED_FOR_DAYS must be a whole number of days from {DEFAULT_KEEP_SAVED_FOR} to 365",
            id='sandbox.E003',
        ))
    hold = getattr(settings, 'SANDBOX_HOLD_MAX_SECONDS', DEFAULT_HOLD_MAX_SECONDS)
    if not isinstance(hold, int) or isinstance(hold, bool) or not 1 <= hold <= MAX_HOLD_MAX_SECONDS:
        errors.append(checks.Error(
            f"SANDBOX_HOLD_MAX_SECONDS must be a whole number of seconds from 1 to {MAX_HOLD_MAX_SECONDS}",
            id='sandbox.E005',
        ))
    domain = getattr(settings, 'SANDBOX_PREVIEW_DOMAIN', '') or ''
    if configured_images and not (isinstance(domain, str) and _HOST.fullmatch(domain.strip().lower())):
        errors.append(checks.Error(
            "SANDBOX_PREVIEW_DOMAIN must name the preview proxy's own domain (for example sbx.example.dev): "
            "every window and preview link is served from it", id='sandbox.E004',
        ))
    return errors
