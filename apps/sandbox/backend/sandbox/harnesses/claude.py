"""Claude Code, in print mode. Each turn is one `claude -p` run; the conversation is kept by Claude Code in
the sandbox under a session id the delegation chooses, so a reply resumes it with `--resume`."""
from __future__ import annotations

import json
import shlex
from typing import Optional

from sandbox.harnesses import NO_SECRET_EXIT, PROMPT_VARIABLE, Harness, TurnEnd

# The sandbox is the boundary: the agent acts without asking, as an agent run there does.
FLAGS = ('--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions')


class Claude(Harness):
    name = 'claude'
    title = 'Claude Code'
    secrets = ('CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY')

    def start(self, session_id: str) -> str:
        return self._command('--session-id', session_id)

    def resume(self, session_id: str) -> str:
        return self._command('--resume', session_id)

    def _command(self, *session: str) -> str:
        # The message goes in on stdin, so one that starts with a dash is not read as an option.
        return self._guard() + f'printf %s "${PROMPT_VARIABLE}" | ' + shlex.join(['claude', '-p', *session, *FLAGS])

    def read(self, log: str, exit_code: Optional[int]) -> TurnEnd:
        if exit_code == NO_SECRET_EXIT:
            return TurnEnd(error=self.missing_secret())
        lines = log.splitlines()
        for line in reversed(lines):
            event = _event(line)
            if event is None or event.get('type') != 'result':
                continue
            text = event.get('result')
            if event.get('is_error') or event.get('subtype') != 'success':
                return TurnEnd(error=str(text or event.get('subtype') or 'The agent stopped with an error'))
            return TurnEnd(reply=str(text or ''))
        said = [line for line in lines if line.strip() and _event(line) is None][-5:]
        ending = 'with no exit code' if exit_code is None else f'with exit code {exit_code}'
        return TurnEnd(error=f"Claude Code ended {ending} and gave no reply" + (
            ": " + ' '.join(line.strip() for line in said) if said else ''))


def _event(line: str) -> Optional[dict]:
    line = line.strip()
    if not line.startswith('{'):
        return None
    try:
        event = json.loads(line)
    except ValueError:
        return None
    return event if isinstance(event, dict) else None
