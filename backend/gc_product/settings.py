"""
Django settings for the gc_product deployment.

Plain Django — edit freely. Values below are the graphcore baseline copied into
this file so you can see and change them; nothing is hidden behind an import.
Credentials still come from ``.env`` (same file docker compose reads).
`graphcore upgrade` merges later template changes into it and keeps your edits.
"""

import os
from pathlib import Path
from urllib.parse import urlsplit

BASE_DIR = Path(__file__).resolve().parent.parent

# In-project apps live at apps/<name>/backend/<name>/ (same nest as published
# pip apps). Put each apps/<name>/backend on sys.path so `import <name>` works.
from graphcore.registry.app_discovery import add_in_project_apps_to_path, discover_graphcore_apps

_APPS_DIR = BASE_DIR.parent / 'apps'
add_in_project_apps_to_path(_APPS_DIR)

SECRET_KEY = os.environ['SECRET_KEY']
DEBUG = os.environ.get('DEBUG', 'False').lower() == 'true'
ALLOWED_HOSTS = os.environ.get('ALLOWED_HOSTS', 'localhost,127.0.0.1').split(',')

ROOT_URLCONF = 'gc_product.urls'
ASGI_APPLICATION = 'gc_product.asgi.application'

POSTGRES_HOST = os.environ.get('POSTGRES_HOST', 'localhost')
POSTGRES_PORT = os.environ.get('POSTGRES_PORT', '5432')
REDIS_HOST = os.environ.get('REDIS_HOST', 'localhost')
REDIS_PORT = os.environ.get('REDIS_PORT', '6379')
REDIS_URL = os.environ.get('REDIS_URL', f'redis://{REDIS_HOST}:{REDIS_PORT}')
REDIS_NS = os.environ.get('REDIS_NS', 'gc_product')

# graphcore apps register by presence: installed packages via the
# `graphcore.apps` entry point group, in-project apps by living in apps/.
GRAPHCORE_APPS = discover_graphcore_apps(_APPS_DIR)

INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    # The kernel's models use GinIndex.
    'django.contrib.postgres',
    'corsheaders',
    'channels',
    'django_celery_beat',
    'graphcore',
] + GRAPHCORE_APPS

# `manage.py test` with no labels also runs the tests of apps in apps/. The project's runner is GraphCore's,
# with worker processes that `--parallel` can start on Python 3.14 (gc_product/test_runner.py).
TEST_RUNNER = 'gc_product.test_runner.TestRunner'

MIDDLEWARE = [
    'django.middleware.security.SecurityMiddleware',
    'corsheaders.middleware.CorsMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
]

# The frontend runs on a different origin than the backend; locally, the Vite
# dev server on FRONTEND_PORT.
FRONTEND_PORT = os.environ.get('FRONTEND_PORT', '3000')
# The web app's full URL, base path included. Every place the agent frontend
# renders links to the same page there (`web:`). The path must match `basePath`
# in react_frontend/src/App.tsx: a project that mounts the app at
# `basePath="/app"` appends `/app` here.
GRAPHCORE_WEB_URL = os.environ.get('GRAPHCORE_WEB_URL', f'http://localhost:{FRONTEND_PORT}').rstrip('/')
_WEB_ORIGIN = '{0.scheme}://{0.netloc}'.format(urlsplit(GRAPHCORE_WEB_URL)) if GRAPHCORE_WEB_URL else ''
CORS_ALLOWED_ORIGINS = list(dict.fromkeys(
    origin.strip().rstrip('/')
    for origin in (
        os.environ.get('CORS_ALLOWED_ORIGINS')
        or f'http://localhost:{FRONTEND_PORT},http://127.0.0.1:{FRONTEND_PORT},{_WEB_ORIGIN}'
    ).split(',')
    if origin.strip()
))

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.postgresql',
        'NAME': os.environ.get('POSTGRES_DB', 'graphcore'),
        'USER': os.environ.get('POSTGRES_USER', 'postgres'),
        'PASSWORD': os.environ.get('POSTGRES_PASSWORD', 'postgres'),
        'HOST': POSTGRES_HOST,
        'PORT': POSTGRES_PORT,
        # Pooled per process: Channels closes the connection before every
        # WebSocket message, so without a pool each message reconnects.
        'CONN_HEALTH_CHECKS': True,
        'OPTIONS': {'pool': {
            'min_size': 1,
            'max_size': int(os.environ.get('POSTGRES_POOL_MAX_SIZE', 10)),
            'timeout': 10,
        }},
    }
}
# Threads per process that WebSocket connections and in-process runs share for
# queries, each holding a pooled connection: keep it below the pool's max_size.
GRAPHCORE_DB_THREADS = int(os.environ.get('GRAPHCORE_DB_THREADS', 4))

# Redis-backed (not LocMemCache): this deployment runs Django behind multiple
# Uvicorn workers plus a separate Celery worker/Beat process (docker-compose.yml),
# so the entity cache and channel layer below must live somewhere shared, not
# per-process memory. Requires the `redis` extra - see kernel/backend/README.md.
CACHES = {
    'default': {
        'BACKEND': 'django_redis.cache.RedisCache',
        'LOCATION': f'{REDIS_URL}/1',
        'KEY_PREFIX': REDIS_NS,
        'TIMEOUT': None,
    }
}

# Seconds a cached entity payload stays warm. A finite TTL means any
# invalidation bug self-heals instead of serving a stale payload forever.
GRAPHCORE_ENTITY_CACHE_TTL = int(os.environ.get('GRAPHCORE_ENTITY_CACHE_TTL', 900))

# Seconds a subject's grants stay cached. A grant write invalidates them at
# once; the TTL bounds a write the cache never heard of. 0 turns the cache off.
GRAPHCORE_GRANT_CACHE_TTL = int(os.environ.get('GRAPHCORE_GRANT_CACHE_TTL', 60))

# Cap on batch-style request inputs (entity_ids, strategy lists, filters) over
# HTTP and WebSocket, so one request can't ask for unbounded work.
GRAPHCORE_MAX_BATCH_SIZE = int(os.environ.get('GRAPHCORE_MAX_BATCH_SIZE', 100))

# Strategy runs: seconds an attempt may take when its strategy declares no
# timeout, attempts before a run fails, seconds a dispatched attempt may wait
# for an environment to pick it up before it is sent again, seconds it may
# wait in all before the run fails, and seconds between reconciler passes
# over schedules and overdue runs.
GRAPHCORE_EXECUTION_DEFAULT_TIMEOUT = int(os.environ.get('GRAPHCORE_EXECUTION_DEFAULT_TIMEOUT', 600))
GRAPHCORE_EXECUTION_MAX_ATTEMPTS = int(os.environ.get('GRAPHCORE_EXECUTION_MAX_ATTEMPTS', 6))
GRAPHCORE_EXECUTION_DISPATCH_TIMEOUT = int(os.environ.get('GRAPHCORE_EXECUTION_DISPATCH_TIMEOUT', 300))
GRAPHCORE_EXECUTION_PENDING_TIMEOUT = int(os.environ.get('GRAPHCORE_EXECUTION_PENDING_TIMEOUT', 900))
GRAPHCORE_RECONCILE_INTERVAL = int(os.environ.get('GRAPHCORE_RECONCILE_INTERVAL', 300))
GRAPHCORE_RUN_RECONCILE_INTERVAL = int(os.environ.get('GRAPHCORE_RUN_RECONCILE_INTERVAL', 60))

# The async queue: strategies with the default ASYNC workload run in async
# workers (`graphcore run --role async-worker`, which `--role all` includes),
# which take them from this Redis. A worker takes work while it has room for
# it, however many attempts it holds. Then, for each async worker: how late
# its event loop may run, and how long its storage work may wait for a
# database thread, before it stops taking work; how many attempts it holds at
# most, as a guard against a runaway; and how often and after how long it
# takes back requests whose delivery was lost.
GRAPHCORE_ASYNC_QUEUE_URL = os.environ.get('GRAPHCORE_ASYNC_QUEUE_URL', f'{REDIS_URL}/5')
GRAPHCORE_ASYNC_PAUSE_DELAY = float(os.environ.get('GRAPHCORE_ASYNC_PAUSE_DELAY', 0.25))
GRAPHCORE_ASYNC_PAUSE_STORAGE_WAIT = float(os.environ.get('GRAPHCORE_ASYNC_PAUSE_STORAGE_WAIT', 0.25))
GRAPHCORE_ASYNC_MAX_IN_FLIGHT = int(os.environ.get('GRAPHCORE_ASYNC_MAX_IN_FLIGHT', 1000))
GRAPHCORE_ASYNC_SCAN_INTERVAL = float(os.environ.get('GRAPHCORE_ASYNC_SCAN_INTERVAL', 5))
GRAPHCORE_ASYNC_SCAN_GRACE = float(os.environ.get('GRAPHCORE_ASYNC_SCAN_GRACE', 3))

# The OIDC issuer every client signs in at. The default is the Keycloak realm
# that `graphcore infra up` runs; any standard OIDC issuer works. The audience
# is what tokens must carry in `aud`. GRAPHCORE_OIDC_INTERNAL_URL is the issuer
# URL as this process reaches it, when that differs (`graphcore docker up`
# sets it for a container reaching the host). The web client is the issuer's
# public client the frontend signs in as; the backend tells the frontend.
GRAPHCORE_TRUSTED_ISSUERS = [{
    'issuer': os.environ.get('GRAPHCORE_OIDC_ISSUER', 'http://localhost:8180/realms/gc_product'),
    'audience': os.environ.get('GRAPHCORE_OIDC_AUDIENCE', 'gc_product'),
    'internal_url': os.environ.get('GRAPHCORE_OIDC_INTERNAL_URL') or None,
    'web_client_id': os.environ.get('GRAPHCORE_OIDC_WEB_CLIENT_ID', 'graphcore-web'),
    # The confidential client this backend exchanges a person's token as, to act
    # for them at a connection (`graphcore identity apply` registers it).
    'backend_client_id': os.environ.get('GRAPHCORE_BACKEND_CLIENT_ID', 'gc_product-backend'),
    'backend_client_secret': os.environ.get('GRAPHCORE_BACKEND_CLIENT_SECRET', ''),
}]

# This deployment's public origin when it sits behind a proxy; unset uses the
# request's own scheme and host.
GRAPHCORE_PUBLIC_URL = os.environ.get('GRAPHCORE_PUBLIC_URL', '')

# The deployment's human-readable name, shown for it in connections' catalogs.
GRAPHCORE_HANDLE = os.environ.get('GRAPHCORE_HANDLE') or 'gc_product'

# Other deployments this one reaches, as `<backend id>=<identity document URL>`,
# comma-separated. Each is mounted at /c/<backend id> for agents, and its
# catalog is listed beside this one's.
GRAPHCORE_CONNECTIONS = dict(
    entry.strip().split('=', 1)
    for entry in os.environ.get('GRAPHCORE_CONNECTIONS', '').split(',') if entry.strip()
)
# Origins that may show this deployment's web app in a frame and host it
# (comma-separated). Whatever serves the web app must send a matching
# `Content-Security-Policy: frame-ancestors` header.
GRAPHCORE_FRAME_ORIGINS = [
    o.strip().rstrip('/') for o in os.environ.get('GRAPHCORE_FRAME_ORIGINS', '').split(',') if o.strip()
]

# Scopes every client asks the issuer for at sign-in, comma-separated: the web
# app, the CLI and MCP hosts. Unset lets the issuer give its defaults.
GRAPHCORE_RESOURCE_SCOPES = [s.strip() for s in os.environ.get('GRAPHCORE_RESOURCE_SCOPES', '').split(',') if s.strip()]

# Whether any authenticated principal can read another user's User
# (username, not credentials - see User.to_client). Off means user
# profiles are private like any other entity.
GRAPHCORE_PUBLIC_USER_READ = os.environ.get('GRAPHCORE_PUBLIC_USER_READ', 'True').lower() == 'true'

CHANNEL_LAYERS = {
    'default': {
        # Pub/sub: a group send is one publish, with no per-connection queue cap
        # or membership expiry. Pub/sub ignores the db number, so `prefix` is
        # what keeps projects sharing a Redis apart. The kernel's layer has
        # clients resync after a Redis reconnect drops messages.
        'BACKEND': 'graphcore.transport.channel_layer.PubSubChannelLayer',
        'CONFIG': {
            'hosts': [f'{REDIS_URL}/2'],
            'prefix': REDIS_NS,
        },
    },
}

CELERY_BROKER_URL = f'{REDIS_URL}/3'
CELERY_RESULT_BACKEND = f'{REDIS_URL}/4'
CELERY_BROKER_TRANSPORT_OPTIONS = {'global_keyprefix': f'{REDIS_NS}:'}
CELERY_RESULT_BACKEND_TRANSPORT_OPTIONS = {'global_keyprefix': f'{REDIS_NS}:'}
CELERY_ACCEPT_CONTENT = ['json']
CELERY_TASK_SERIALIZER = 'json'
CELERY_RESULT_SERIALIZER = 'json'
CELERY_TIMEZONE = 'UTC'

# Agents: one key per model provider, and the models a conversation may use.
# A provider with no key is absent: its models are not offered.
ANTHROPIC_API_KEY = os.environ.get('ANTHROPIC_API_KEY', '')
OPENAI_API_KEY = os.environ.get('OPENAI_API_KEY', '')
GOOGLE_API_KEY = os.environ.get('GOOGLE_API_KEY', '')
AGENTS_DEFAULT_MODEL = os.environ.get('AGENTS_DEFAULT_MODEL', 'anthropic/claude-sonnet-5-5')
# Context sizes are each provider's documented window. Output is capped at 64K, under every
# model's limit (Gemini's is 65,536): a reply cut off at the cap loses the rest of its turn.
AGENTS_MODELS = [
    {'id': 'anthropic/claude-opus-5-5', 'context_size': 1_000_000, 'max_output_tokens': 64_000},
    {'id': 'anthropic/claude-sonnet-5-5', 'context_size': 1_000_000, 'max_output_tokens': 64_000},
    {'id': 'openai/gpt-6.2-astra', 'context_size': 1_050_000, 'max_output_tokens': 64_000},
    {'id': 'openai/gpt-6.2-sol', 'context_size': 1_050_000, 'max_output_tokens': 64_000},
    {'id': 'google/gemini-4-carbon', 'context_size': 1_048_576, 'max_output_tokens': 64_000},
    {'id': 'google/gemini-4-neon', 'context_size': 1_048_576, 'max_output_tokens': 64_000},
]

# Sandboxes: Linux machines rented from the provider SANDBOX_PROVIDER names,
# `daytona` (the default) or `fake`. Nothing else chooses it.
SANDBOX_PROVIDER = os.environ.get('SANDBOX_PROVIDER', 'daytona')
# `daytona`: DAYTONA_API_KEY is this deployment's own project at Daytona.
# Everything in that project is the deployment's, and what no sandbox owns is
# deleted from it. Without the key, every call to Daytona fails and says so.
DAYTONA_API_KEY = os.environ.get('DAYTONA_API_KEY', '')
# `fake` rents nothing: it keeps its machines in a file. SANDBOX_FAKE_CONTAINER names a running local container
# of the base image (apps/sandbox/image/README.md); the provider then runs commands and windows in it.
_PROVIDER_SETTINGS = {
    # `region`: where machines are made and looked up: a region or a group of them (`us`, the default: Daytona
    # places a machine in the group's region that fits). SANDBOX_DAYTONA_REGION overrides it (`daytona region list`).
    # `image_region`: where the machine image is built, one concrete region (Daytona refuses a group for an image).
    # A machine can be made from an image in any region, and images are found by name wherever they are, so the
    # default is where the project's images already are. SANDBOX_DAYTONA_IMAGE_REGION overrides it.
    # See "Regions" in apps/sandbox/image/README.md.
    'daytona': {
        'region': os.environ.get('SANDBOX_DAYTONA_REGION', '').strip() or 'us',
        'image_region': os.environ.get('SANDBOX_DAYTONA_IMAGE_REGION', '').strip() or 'us-east-ash-1',
    },
    'fake': {'container': os.environ['SANDBOX_FAKE_CONTAINER']} if os.environ.get('SANDBOX_FAKE_CONTAINER') else {},
}
# A name the app does not ship fails the app's system check.
SANDBOX_PROVIDERS = {SANDBOX_PROVIDER: _PROVIDER_SETTINGS.get(SANDBOX_PROVIDER, {})}
# What a sandbox runs. `build`: the app's own image apps/sandbox/image/standard, named at
# the provider by a hash of what it is built from (gc-sandbox-standard-<hash>).
# `manage.py sandbox_image standard --ensure` builds it there if it is not there yet.
SANDBOX_IMAGES = {'standard': {'build': 'standard'}}
# How big a sandbox is, fixed at create: its machine boots with exactly this. vCPUs are
# even (providers count cores of 2). The first is the default.
SANDBOX_SIZES = {
    'standard': {'vcpu': 4, 'memory_gib': 4, 'disk_gib': 20},
    'large': {'vcpu': 4, 'memory_gib': 8, 'disk_gib': 40},
}
# The longest a held run (`hold: true`) keeps its sandbox on, in seconds from the run's start (default 30
# minutes). Then the hold is released: the command carries on, and the sandbox stops when it is idle.
SANDBOX_HOLD_MAX_SECONDS = int(os.environ.get('SANDBOX_HOLD_MAX_SECONDS', '').strip() or 1800)
# The preview proxy's own domain (`manage.py sandbox_proxy`): every window and
# preview link of a sandbox is a host on it.
SANDBOX_PREVIEW_DOMAIN = os.environ.get('SANDBOX_PREVIEW_DOMAIN', 'sbx.localhost:8144' if DEBUG else '')

# Audio: the speech-to-text model dictation uses. It needs its provider's key above.
AUDIO_TRANSCRIPTION_MODEL = os.environ.get('AUDIO_TRANSCRIPTION_MODEL', 'openai/gpt-4o-mini-transcribe')

LANGUAGE_CODE = 'en-us'
TIME_ZONE = 'UTC'
USE_I18N = True
USE_TZ = True

STATIC_URL = 'static/'
DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# Workspace: the addresses of the apps a new workspace shows, comma-separated
# (a bare route is on this deployment). Unset, every app in its catalog.
WORKSPACE_DEFAULT_APPS = os.environ.get('WORKSPACE_DEFAULT_APPS') or None
