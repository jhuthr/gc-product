"""Authorization policy for the workspace app.

GraphCore provides secure defaults for every registered entity:
Viewer can read, Editor can read/write/delete, and Admin can also manage
access. Custom policy is only needed for domain-specific permissions, roles,
public access, or an exhaustive strategy allowlist.

See ``graphcore docs distro/custom-authorization`` for guidance.
"""

from graphcore.public.auth.policy import AccessPolicy


def configure(policy: AccessPolicy) -> None:
    """Add this app's custom authorization rules during startup."""
    pass
