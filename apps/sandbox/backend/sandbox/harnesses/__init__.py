"""Coding agents a delegation hands work to (docs/SANDBOX_TDD.md, Delegation). Each harness is an adapter:
the command that starts a conversation, the command that continues it, the secrets it signs in with, and how
to read a turn's reply from the turn's log. The person's or agent's message is never in a command: it reaches
the harness as `$GC_PROMPT`, so it needs no quoting."""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Optional

# The variable a turn's message is passed in.
PROMPT_VARIABLE = 'GC_PROMPT'
# How a turn's command says no secret the harness signs in with is there.
NO_SECRET_EXIT = 64


@dataclass(frozen=True)
class TurnEnd:
    """What a turn left: the agent's reply, or why there is none."""
    reply: Optional[str] = None
    error: Optional[str] = None


class Harness(ABC):
    name: str
    title: str
    # Any one of these, stored as a secret at the provider, signs the harness in.
    secrets: tuple[str, ...]

    @abstractmethod
    def start(self, session_id: str) -> str:
        """The command that starts a conversation under `session_id` with `$GC_PROMPT`."""

    @abstractmethod
    def resume(self, session_id: str) -> str:
        """The command that continues the conversation with `$GC_PROMPT`."""

    @abstractmethod
    def read(self, log: str, exit_code: Optional[int]) -> TurnEnd:
        """The end of a finished turn's log, read into its reply or its error."""

    def missing_secret(self) -> str:
        names = ' or '.join(self.secrets)
        return (
            f"{self.title} needs a {names} secret, and the sandbox's owner has none. The owner stores one with "
            "`set_secret` (on a subscription, the output of `claude setup-token` as CLAUDE_CODE_OAUTH_TOKEN for "
            "api.anthropic.com); running sandboxes get it at once"
        )

    def _guard(self) -> str:
        """A shell test that ends the turn with `NO_SECRET_EXIT` when no secret the harness needs is set."""
        test = ''.join(f'${{{name}:-}}' for name in self.secrets)
        return (f'if [ -z "{test}" ]; then echo "gc: no {" or ".join(self.secrets)} in this sandbox" >&2; '
                f'exit {NO_SECRET_EXIT}; fi; ')


def harnesses() -> dict[str, Harness]:
    from sandbox.harnesses.claude import Claude
    return {harness.name: harness for harness in (Claude(),)}


def harness(name: str) -> Optional[Harness]:
    return harnesses().get(name)
