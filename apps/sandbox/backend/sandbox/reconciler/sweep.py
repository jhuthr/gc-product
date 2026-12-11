"""The sweep (docs/SANDBOX_TDD.md, The sweep): everything this deployment made
at a provider belongs to one of its entities, or is deleted.

Its own things are the ones whose names carry its backend id. It leaves
everything else in the project alone, so deployments can share a project, and
it deletes a thing only after asking for its entity by id and finding none:
never because a list came back short."""
from __future__ import annotations

import logging
from dataclasses import dataclass, field

from graphcore.public.background import all_entities, graph_api
from graphcore.public.persistence import AllOf, Equal

from sandbox import keys, runs
from sandbox.entities.sandbox import Sandbox, Secret
from sandbox.providers.port import Inventory, ProviderError, SandboxProvider
from sandbox.reconciler import actions

logger = logging.getLogger(__name__)

APP_ID = 'sandbox'


@dataclass
class Swept:
    machines: list[str] = field(default_factory=list)
    snapshots: list[str] = field(default_factory=list)
    secrets: list[str] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)


async def _exists(entity_type: type, where) -> bool:
    return bool((await all_entities(APP_ID, entity_type, where=where, limit=1)).entities)


async def _let_go(provider_name: str, provider: SandboxProvider, inventory: Inventory, name: str,
                  orphans: list[str]) -> None:
    """Take a secret its owner deleted out of the owner's machines, so the provider will delete it."""
    parsed = keys.owner_and_name(name)
    if parsed is None:
        return
    owner_id = parsed[0]
    kept = [each for each in await actions.owner_secrets(provider, owner_id) if each not in orphans]
    cursor = None
    while True:
        page = await all_entities(
            APP_ID, Sandbox, where=AllOf((Equal('owner', owner_id), Equal('provider', provider_name))), cursor=cursor)
        for sandbox in page.entities:
            machine = inventory.of(keys.key_of(sandbox.entity_id)).machine
            if machine is None:
                continue
            try:
                await provider.attach_secrets(machine, kept)
                await runs.sync_secrets(provider, machine)
            except ProviderError as exc:
                logger.info("Could not take %s out of %s: %s", name, machine.key, exc)
        cursor = page.next_cursor
        if cursor is None:
            return


async def sweep(provider_name: str, provider: SandboxProvider, inventory: Inventory, known: set[str]) -> Swept:
    """Delete what no entity owns. `known` is the sandboxes the pass listed: a key among them is kept without
    asking again."""
    swept = Swept()
    backend_id = graph_api().backend_id()

    async def remove(kind: list, name: str, delete) -> None:
        try:
            await delete
            kind.append(name)
        except ProviderError as exc:
            # A later pass tries again: the snapshot of a machine still being deleted, a provider that is down.
            swept.failed.append(name)
            log = logger.info if exc.code == 'in_use' else logger.warning
            log("Could not delete %s at %s: %s", name, provider_name, exc)

    for key in sorted(inventory.keys()):
        sandbox_id = keys.sandbox_of(key)
        if sandbox_id is None or keys.backend_of(sandbox_id) != backend_id:
            # Another deployment's, or made by hand: not this deployment's to delete.
            continue
        if sandbox_id in known or await _exists(Sandbox, Equal('entity_id', sandbox_id)):
            # Its own visit keeps it to one machine and one snapshot, and expires its saved state.
            continue
        found = inventory.of(key)
        for machine in found.machines:
            await remove(swept.machines, machine.id, provider.destroy(machine))
        for snapshot in found.snapshots:
            await remove(swept.snapshots, snapshot.name, provider.delete_snapshot(snapshot))
    orphans = []
    for name in inventory.secrets:
        parsed = keys.owner_and_name(name)
        if parsed is None or keys.backend_of(parsed[0]) != backend_id:
            continue
        if await _exists(Secret, AllOf((
                Equal('holder', parsed[0]), Equal('provider', provider_name), Equal('name', parsed[1])))):
            continue
        orphans.append(name)
    for name in orphans:
        try:
            await provider.delete_secret(name)
        except ProviderError as exc:
            if exc.code != 'in_use':
                swept.failed.append(name)
                logger.warning("Could not delete %s at %s: %s", name, provider_name, exc)
                continue
            # A machine still has it: its owner's machines are given what the owner still has stored.
            await _let_go(provider_name, provider, inventory, name, orphans)
            await remove(swept.secrets, name, provider.delete_secret(name))
        else:
            swept.secrets.append(name)
    if swept.machines or swept.snapshots or swept.secrets:
        logger.warning(
            "Swept %s: %d machines, %d snapshots and %d secrets no entity owned", provider_name,
            len(swept.machines), len(swept.snapshots), len(swept.secrets),
        )
    return swept
