from typing import Optional

from graphcore.public.entities import Deployment, Entity
from graphcore.public.errors import Conflict, InvalidRequest, KernelError, NotFound
from graphcore.public.persistence import EntityFilter, Equal
from graphcore.public.strategies import Strategy, StrategyRequestPayload, register_strategy

from sandbox import addresses, conf, errors, keys, locks, runs, upkeep
from sandbox.entities.sandbox import DesiredState, Environment, ObservedStatus, ProviderName, Run, Sandbox
from sandbox.providers import registry
from sandbox.providers.port import MachineSpec, ProviderError
from sandbox.reconciler import actions
from sandbox.reconciler.plan import status_of
from sandbox.strategies._schema import API_KEY_AGENTS, KEEP_SAVED_FOR, NAME, PORTS, STOP_AFTER, image_schema, params, size_schema

# The setup run's request id: asking for the setup again finds the run it started.
SETUP_REQUEST = 'setup'

GONE = "Its saved state is gone: it was kept longer than its limit, or deleted at the provider. Delete it and create another."


def _ports(given: list) -> list[int]:
    reserved = sorted(set(given) & conf.RESERVED_PORTS)
    if reserved:
        raise InvalidRequest(
            f"Port {reserved[0]} is used by the sandbox itself and cannot be a preview link", ports=reserved,
        )
    return sorted(set(given))


def _set(sandbox: Sandbox, given: dict) -> None:
    """Set the settings a caller gave, each within its bounds."""
    if 'name' in given:
        sandbox.name = given['name'].strip()
    if 'ports' in given:
        sandbox.ports = _ports(given['ports'])
    if 'stop_after' in given:
        sandbox.stop_after = given['stop_after']
    if 'keep_saved_for' in given:
        limit = conf.max_keep_saved_for()
        if given['keep_saved_for'] > limit:
            raise InvalidRequest(f"Saved state is kept {limit} days at most here", maximum=limit)
        sandbox.keep_saved_for = given['keep_saved_for']
    if 'api_key_agents' in given:
        sandbox.api_key_agents = sorted(set(given['api_key_agents']))


def _choice(given: dict) -> tuple[conf.Image, conf.Size, str]:
    """The image and size a caller named, else the defaults, and the provider they run on. An environment saved
    before a name was taken out of the settings may name one that is gone."""
    provider = conf.default_provider()
    image_name, size_name = given.get('image') or conf.default_image(), given.get('size') or conf.default_size()
    image, size = conf.images().get(image_name or ''), conf.sizes().get(size_name or '')
    if provider is None or image_name is None or size_name is None:
        raise InvalidRequest("No sandbox image or size is configured here")
    if image is None:
        raise InvalidRequest(f"No image named {image_name!r} is configured here", images=list(conf.images()))
    if size is None:
        raise InvalidRequest(f"No size named {size_name!r} is configured here", sizes=list(conf.sizes()))
    return image, size, provider


def _latest_use(sandbox: Sandbox):
    return max((at for at in (sandbox.last_active_at, sandbox.started_at) if at is not None), default=None)


@register_strategy(Deployment)
class ListOptions(Strategy):
    strategy_description = (
        "Returns the images and sizes a sandbox can be created with, the defaults, and the bounds of a sandbox's "
        "settings"
    )
    read_only_strategy = True
    param_schema = params({})

    async def apply(self) -> tuple:
        self.strategy_request.ret_val.update({
            'images': [{'name': image.name} for image in conf.images().values()],
            'sizes': [
                {'name': size.name, 'vcpu': size.vcpu, 'memory_gib': size.memory_gib, 'disk_gib': size.disk_gib}
                for size in conf.sizes().values()
            ],
            'default_image': conf.default_image(),
            'default_size': conf.default_size(),
            'providers': list(conf.providers()),
            'stop_after': {'minimum': conf.MIN_STOP_AFTER, 'maximum': conf.MAX_STOP_AFTER,
                           'default': conf.DEFAULT_STOP_AFTER},
            'keep_saved_for': {'minimum': 1, 'maximum': conf.max_keep_saved_for(),
                               'default': min(conf.DEFAULT_KEEP_SAVED_FOR, conf.max_keep_saved_for())},
            'max_ports': conf.MAX_PORTS,
        })
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=None)


@register_strategy(Entity)
class CreateSandbox(Strategy):
    strategy_description = (
        "Creates a running sandbox of an image and a size, inside the target or top-level, owned by the caller, "
        "with the secrets the caller has stored at its provider. With `environment`, it takes that environment's "
        "image, size and settings where none are given, and starts its setup script as a run"
    )

    @classmethod
    def get_request_schema(cls) -> dict:
        return params({
            "name": NAME,
            "image": image_schema("An image from ListOptions; the environment's or the default when omitted"),
            "size": size_schema(
                "A size from ListOptions, fixed for the sandbox's life; the environment's or the default when omitted",
            ),
            "ports": PORTS, "stop_after": STOP_AFTER, "api_key_agents": API_KEY_AGENTS,
            "keep_saved_for": {**KEEP_SAVED_FOR, "maximum": conf.max_keep_saved_for()},
            "environment": {
                "type": "string", "minLength": 1, "maxLength": 96,
                "description": (
                    "An environment's id, one you can read. Its setup script runs once in the new sandbox, as you: "
                    "in your sandbox, with your secrets. The result names the run; the sandbox is ready when it ends"
                ),
            },
        })

    async def apply(self) -> tuple:
        given = dict(self.strategy_request.param_config)
        environment = await self._environment(given.pop('environment', None))
        given = {**self._from(environment), **given}
        image, size, provider_name = _choice(given)
        sandbox = self.session.create(Sandbox, parent_id=self.entity.entity_id if self.entity is not None else None)
        sandbox.image, sandbox.size = image.name, size.name
        sandbox.provider = ProviderName(provider_name)
        sandbox.stop_after = conf.DEFAULT_STOP_AFTER
        sandbox.keep_saved_for = min(conf.DEFAULT_KEEP_SAVED_FOR, conf.max_keep_saved_for())
        _set(sandbox, given)
        sandbox.environment = environment.entity_id if environment is not None else None
        sandbox.desired_state = DesiredState.RUNNING
        sandbox.started_at = conf.now()
        key = keys.key_of(sandbox.entity_id)
        spec = MachineSpec(image=image.image, vcpu=size.vcpu, memory_gib=size.memory_gib, disk_gib=size.disk_gib)
        async with locks.sandbox_lock(sandbox.entity_id):
            sandbox = await self.save_entity(sandbox)
            try:
                provider = registry.provider(provider_name)
                secrets = await actions.owner_secrets(provider, self.principal_entity_id)
                machine = await provider.create(spec, key, secrets=secrets)
                given_secrets = await actions.sync_secrets(provider, machine, owner_id=None)
                if sandbox.api_key_agents:
                    # A new machine lets no agent run on an API key until it is told to.
                    await actions.allow_keys(provider, machine, sandbox.api_key_agents)
                setup = environment.setup if environment is not None else ''
                if setup.strip() and secrets and not given_secrets:
                    # The script runs once and may need them. A new machine's first command can go unanswered
                    # (Daytona's proxy answers 504), so ask again: the script is not started without them.
                    await runs.sync_secrets(provider, machine)
            except ProviderError as exc:
                # A sandbox is created running or not at all.
                await self.session.delete_tree(sandbox.entity_id)
                raise errors.refusal(exc, provider_name.title())
        if setup.strip():
            sandbox = await self._set_up(sandbox, setup)
        await upkeep.visit_soon(sandbox.entity_id)
        self.strategy_request.ret_val.update({
            'sandbox_id': sandbox.entity_id,
            'preview_urls': addresses.preview_urls(sandbox.entity_id, sandbox.ports),
            **({'setup_run_id': sandbox.setup_run} if sandbox.setup_run else {}),
        })
        return self.strategy_request, self.entity

    async def _environment(self, environment_id: Optional[str]) -> Optional[Environment]:
        """The environment named, which the caller must be able to read."""
        if environment_id is None:
            return None
        environment = await self.get_entity(environment_id)
        if not isinstance(environment, Environment):
            raise InvalidRequest(f"{environment_id} is not an environment")
        return environment

    @staticmethod
    def _from(environment: Optional[Environment]) -> dict:
        """What a new sandbox takes from its environment, where its creator gives nothing else."""
        if environment is None:
            return {}
        settings = {'name': environment.name, 'ports': list(environment.ports)}
        for name in ('image', 'size'):
            if getattr(environment, name) is not None:
                settings[name] = getattr(environment, name)
        if environment.stop_after is not None:
            settings['stop_after'] = environment.stop_after
        if environment.keep_saved_for is not None:
            # The deployment's limit may have come down since the environment was saved.
            settings['keep_saved_for'] = min(environment.keep_saved_for, conf.max_keep_saved_for())
        return settings

    async def _set_up(self, sandbox: Sandbox, setup: str) -> Sandbox:
        """Start the environment's script as a run of the new sandbox, and record which run it is. The run
        holds the sandbox on until the script ends, however long that takes."""
        # `commands` imports this module.
        from sandbox.strategies.commands import RunCommand

        try:
            started, _ = await self.execute_request(RunCommand.request_constructor(
                sandbox.entity_id, command=setup, wait=False, hold=True, request_id=SETUP_REQUEST))
        except KernelError:
            # A sandbox of an environment is created with its setup started or not at all.
            await self.session.delete_tree(sandbox.entity_id)
            raise
        sandbox = await self.get_entity(sandbox.entity_id)
        sandbox.setup_run = started.ret_val['run_id']
        return await self.save_entity(sandbox)

    @classmethod
    def request_constructor(cls, target_entity_id: Optional[str] = None, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Sandbox)
class UpdateSandbox(Strategy):
    strategy_description = (
        "Changes a sandbox's name, its preview ports, how long it stays on unused, how long its saved state is kept, "
        "or which of its coding agents run on an API key. `reached` is false when a running sandbox could not be "
        "told of a new API key choice: it takes it when it is next started"
    )

    @classmethod
    def get_request_schema(cls) -> dict:
        return params({
            "name": NAME, "ports": PORTS, "stop_after": STOP_AFTER, "api_key_agents": API_KEY_AGENTS,
            "keep_saved_for": {**KEEP_SAVED_FOR, "maximum": conf.max_keep_saved_for()},
        })

    async def apply(self) -> tuple:
        sandbox = self.entity
        before = list(sandbox.api_key_agents)
        _set(sandbox, self.strategy_request.param_config)
        if sandbox.api_key_agents != before and sandbox.desired_state == DesiredState.RUNNING:
            sandbox = await self.save_entity(sandbox)
            self.strategy_request.ret_val['reached'] = await self._tell(sandbox)
        return self.strategy_request, sandbox

    @staticmethod
    async def _tell(sandbox: Sandbox) -> bool:
        """Tell its machine which coding agents run on an API key, if it has one. A machine started meanwhile is
        told by its start, which reads the choice once it holds the lock."""
        provider = registry.provider(sandbox.provider)
        async with locks.sandbox_lock(sandbox.entity_id):
            try:
                machine = (await provider.find(keys.key_of(sandbox.entity_id))).machine
            except ProviderError:
                return False
            return machine is None or await actions.allow_keys(provider, machine, sandbox.api_key_agents)

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Sandbox)
class Start(Strategy):
    strategy_description = (
        "Wants the sandbox running, and starts its machine at once if it is stopped, as it was left. "
        "Returns its preview links"
    )
    param_schema = params({})

    async def apply(self) -> tuple:
        sandbox_id, now = self.entity.entity_id, conf.now()
        started = self.entity.started_at
        if (self.entity.desired_state != DesiredState.RUNNING or started is None
                or now - started >= conf.HEARTBEAT_EVERY):
            self.entity.desired_state = DesiredState.RUNNING
            self.entity.started_at = now
            self.entity = await self.save_entity(self.entity)
        try:
            async with locks.sandbox_lock(sandbox_id):
                # Never act on what was read before the lock: a stop may have been under way.
                sandbox = await self.get_entity(sandbox_id)
                outcome = await actions.converge(sandbox)
        except ProviderError as exc:
            await upkeep.visit_soon(sandbox_id)
            raise errors.refusal(exc, str(self.entity.provider).title())
        await upkeep.visit_soon(sandbox_id)
        if outcome.status == ObservedStatus.GONE:
            raise Conflict(GONE)
        if outcome.machine is None:
            raise Conflict("It was stopped again while it was starting")
        self.entity = sandbox
        self.strategy_request.ret_val.update({
            'preview_urls': addresses.preview_urls(sandbox_id, sandbox.ports),
            'window_urls': addresses.window_urls(sandbox_id),
        })
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config={})


@register_strategy(Sandbox)
class Stop(Strategy):
    strategy_description = "Wants the sandbox stopped: its machine is saved as it is and costs no compute until it is started"
    param_schema = params({
        "idle_since": {
            "type": "string", "format": "date-time",
            "description": "Set by the idle rule: the last use it saw. The stop is refused if the sandbox was used after it",
        },
    })

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        if 'idle_since' in given:
            idle_since = Sandbox.parse_field('started_at', given['idle_since'])
            latest = _latest_use(self.entity)
            if latest is not None and latest > idle_since:
                raise Conflict("The sandbox was used after it was found idle", used_at=latest.isoformat())
        if self.entity.desired_state != DesiredState.STOPPED:
            self.entity.desired_state = DesiredState.STOPPED
            self.entity = await self.save_entity(self.entity)
        await upkeep.visit_soon(self.entity.entity_id)
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Sandbox)
class Heartbeat(Strategy):
    strategy_description = "Records that the sandbox is in use now, at most once a minute. Run by the reconciler, which reads use from the machine"
    param_schema = params({})

    async def apply(self) -> tuple:
        now, last = conf.now(), self.entity.last_active_at
        if last is None or now - last >= conf.HEARTBEAT_EVERY:
            self.entity.last_active_at = now
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config={})


@register_strategy(Sandbox)
@register_strategy(Run)
class Observe(Strategy):
    strategy_description = (
        "Asks the provider what a sandbox or a run really is and records it, after making the provider match "
        "what the sandbox should be. Takes nothing from its caller"
    )
    param_schema = params({})

    async def apply(self) -> tuple:
        if isinstance(self.entity, Run):
            await self._observe_run(self.entity)
        else:
            await self._observe_sandbox(self.entity.entity_id)
        return self.strategy_request, self.entity

    async def _observe_sandbox(self, sandbox_id: str) -> None:
        async with locks.sandbox_lock(sandbox_id):
            sandbox = await self.get_entity(sandbox_id)
            error = None
            try:
                outcome = await actions.converge(sandbox)
                status, saved_at = outcome.status, outcome.saved_at
            except ProviderError as exc:
                # The step is tried again at every pass; this only says why it has not happened yet.
                error = exc.message
                status, saved_at = await self._after_failure(sandbox)
            self.entity = sandbox
            # A delete does not wait for this lock, and a stop can take minutes at the provider. Saving what was
            # read before it would create the sandbox again; the sweep removes what the provider still has.
            current = await self._current(sandbox_id)
            if current is None:
                return
            if (current.observed_status, current.saved_at, current.error) != (status, saved_at, error):
                current.observed_status, current.saved_at, current.error = status, saved_at, error
                current = await self.save_entity(current)
            self.entity = current
        if status == ObservedStatus.GONE:
            for run in await self._unfinished_runs(sandbox_id):
                run.ended_at = conf.now()
                await self.save_entity(run)

    async def _current(self, entity_id: str):
        """The entity as it is now, or None if it was deleted."""
        try:
            return await self.get_entity(entity_id)
        except NotFound:
            return None

    @staticmethod
    async def _after_failure(sandbox: Sandbox) -> tuple:
        try:
            provider = registry.provider(sandbox.provider)
            return status_of(await provider.find(keys.key_of(sandbox.entity_id)))
        except ProviderError:
            return ObservedStatus.ERROR, sandbox.saved_at

    async def _unfinished_runs(self, sandbox_id: str) -> list[Run]:
        found = await self.session.list_all(EntityFilter(
            type_ids=frozenset({Run.get_entity_type_id()}), parent_id=sandbox_id, where=Equal('ended_at', None),
        ))
        return [run for run in found if isinstance(run, Run)]

    async def _observe_run(self, run: Run) -> None:
        if run.ended_at is not None:
            return
        sandbox = await self.get_entity(run.parent_id)
        try:
            provider = registry.provider(sandbox.provider)
            found = await provider.find(keys.key_of(sandbox.entity_id))
            ended = await self._run_ended(provider, found, run)
        except ProviderError as exc:
            raise errors.refusal(exc, str(sandbox.provider).title())
        if ended is None:
            return
        # As for a sandbox: the run, with its sandbox, may have been deleted while the provider answered.
        current = await self._current(run.entity_id)
        if current is None or current.ended_at is not None:
            if current is not None:
                self.entity = current
            return
        current.exit_code, current.ended_at = ended
        self.entity = await self.save_entity(current)

    @staticmethod
    async def _run_ended(provider, found, run: Run) -> Optional[tuple]:
        """`(exit_code, ended_at)` if the run has ended, else None."""
        if found.machine is None:
            # Stopped, its runs are frozen with it; gone, they ended with no exit code.
            return (None, conf.now()) if found.snapshot is None else None
        state = (await runs.status(provider, found.machine)).runs.get(runs.machine_run_id(run.entity_id))
        if state is None:
            return None, conf.now()
        if state.ended:
            return state.exit_code, state.ended_at or conf.now()
        return None

    @classmethod
    def request_constructor(cls, target_entity_id: str) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config={})

