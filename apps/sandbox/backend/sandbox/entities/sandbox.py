from datetime import datetime
from enum import StrEnum
from typing import ClassVar, Optional

from graphcore.public.entities import Entity, register_entity

from sandbox import addresses


class DesiredState(StrEnum):
    RUNNING = 'running'
    STOPPED = 'stopped'


class ObservedStatus(StrEnum):
    RUNNING = 'running'
    STOPPED = 'stopped'
    GONE = 'gone'
    ERROR = 'error'


class ProviderName(StrEnum):
    """One member per adapter the app ships."""
    DAYTONA = 'daytona'
    FAKE = 'fake'


@register_entity()
class Sandbox(Entity):
    """A machine at one provider. Desired fields say what it should be; observed
    fields say what the provider has, and nothing decides from them."""
    write_once_fields: ClassVar[tuple[str, ...]] = ('image', 'size', 'provider', 'environment', 'setup_run')

    name: str = ''
    # Desired, fixed at create: the names of a configured image and size.
    image: Optional[str] = None
    size: Optional[str] = None
    provider: Optional[ProviderName] = None
    # The environment it was created from, and the run of that environment's setup script, if it had one.
    environment: Optional[str] = None
    setup_run: Optional[str] = None
    # Desired.
    ports: list[int] = []
    stop_after: int = 10
    keep_saved_for: int = 14
    desired_state: DesiredState = DesiredState.RUNNING
    started_at: Optional[datetime] = None
    # Reported.
    last_active_at: Optional[datetime] = None
    # Observed.
    observed_status: Optional[ObservedStatus] = None
    saved_at: Optional[datetime] = None
    error: Optional[str] = None

    @property
    def window_urls(self) -> dict[str, str]:
        """Where its terminal, browser, coding agents and editor are served, which follows from its id."""
        return addresses.window_urls(self.entity_id)

    @property
    def mcp_url(self) -> str:
        """Where an agent outside it drives its browser."""
        return addresses.mcp_url(self.entity_id)

    @property
    def preview_urls(self) -> dict[str, str]:
        """Its preview links, by port."""
        return addresses.preview_urls(self.entity_id, self.ports)

    def to_client(self) -> dict:
        data = super().to_client()
        data['window_urls'] = self.window_urls
        data['preview_urls'] = self.preview_urls
        data['mcp_url'] = self.mcp_url
        return data


@register_entity()
class Run(Entity):
    """One command run in a sandbox. `exit_code` and `ended_at` are observed."""
    display_field: ClassVar[str] = 'command'
    write_once_fields: ClassVar[tuple[str, ...]] = ('sandbox_id', 'request_id')

    command: str = ''
    cwd: Optional[str] = None
    hold: bool = False
    request_id: Optional[str] = None
    # The run's sandbox, beside `parent_id`, so the store keeps one run per request id.
    sandbox_id: Optional[str] = None
    started_at: Optional[datetime] = None
    exit_code: Optional[int] = None
    ended_at: Optional[datetime] = None


@register_entity()
class Secret(Entity):
    """The name of a credential stored at a provider. The value is only there."""
    write_once_fields: ClassVar[tuple[str, ...]] = ('provider', 'name', 'holder')

    name: str = ''
    provider: Optional[ProviderName] = None
    hosts: list[str] = []
    # The secret's owner, beside `owner`, so the store keeps one per name per owner per provider.
    holder: Optional[str] = None


@register_entity()
class Environment(Entity):
    """What a sandbox is created from, saved: an image and a size, the settings a new sandbox starts with, and a setup
    script. The script is text here; it runs only in a sandbox created from the environment, once."""
    name: str = ''
    # A shell script, as its owner wrote it.
    setup: str = ''
    # Each is the deployment's default when not set.
    image: Optional[str] = None
    size: Optional[str] = None
    ports: list[int] = []
    stop_after: Optional[int] = None
    keep_saved_for: Optional[int] = None
