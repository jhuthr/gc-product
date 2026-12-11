"""The app's locks, held across provider calls and across every process
(docs/SANDBOX_TDD.md, Reconciler)."""
from graphcore.public.locks import advisory_lock


def sandbox_lock(sandbox_id: str):
    """One stop, start or observation of a sandbox at a time."""
    return advisory_lock(f'sandbox:{sandbox_id}')


def pass_lock():
    """One reconciler pass at a time; a pass that finds it held does nothing."""
    return advisory_lock('sandbox:pass', wait=False)
