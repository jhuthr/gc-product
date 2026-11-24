"""The app's settings, read from Django's settings."""
from typing import Optional

from django.conf import settings


def default_apps() -> Optional[list[str]]:
    """`WORKSPACE_DEFAULT_APPS`: the addresses a new workspace shows, as a list
    or comma-separated. Unset, a new workspace shows every app of the home connection."""
    value = getattr(settings, 'WORKSPACE_DEFAULT_APPS', None)
    if isinstance(value, str):
        value = [part.strip() for part in value.split(',') if part.strip()]
    return list(value) if value else None
