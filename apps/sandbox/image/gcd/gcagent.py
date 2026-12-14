"""
gc-agent: the coding agents of a GraphCore machine, as the backend reaches
them. It asks the Agents daemon (agents.py) over loopback and prints its
answer; it is installed as /usr/local/bin/gc-agent and called through the
host platform's exec API, as gc-run is.

    gc-agent list [--agent A] [--cwd DIR] [--state S] [--limit N]
    gc-agent start [--agent A] [--cwd DIR] -- MESSAGE
    gc-agent send --session ID -- MESSAGE
    gc-agent wait --session ID --timeout SECONDS
    gc-agent stop --session ID
    gc-agent read --session ID [--turn N] [--steps] [--step K] [--search T] [--offset N] [--limit N]

Every call prints one line of JSON and exits 0. Errors are one line on
stderr, `gc-agent: <message>`, with the exit code: 2 bad usage (an unknown
agent, a folder that is not one, a turn or step that does not exist), 3 an
unknown session, 4 a turn in progress, 5 no secret for the coding agent,
6 the coding agent is not in this image, 1 anything else. The shapes are in
PROTOCOL.md ("gc-agent").

The message is one argument, after `--`: it goes to the daemon as JSON and
to the coding agent as an ACP prompt, and no shell reads it.

`wait` stamps activity when it starts and every 30 s while it waits, as
`gc-run wait` does: someone waiting on a coding agent is using the machine.

Standard library only: it starts on every call.
"""
import argparse
import http.client
import json
import math
import socket
import sys
import time

from . import activity, agents_port

EXIT_ERROR, EXIT_USAGE, EXIT_UNKNOWN_SESSION, EXIT_BUSY, EXIT_NO_SECRET, EXIT_NOT_INSTALLED = 1, 2, 3, 4, 5, 6
EXIT_OF = {"invalid": EXIT_USAGE, "not_found": EXIT_UNKNOWN_SESSION, "conflict": EXIT_BUSY,
           "no_secret": EXIT_NO_SECRET, "not_installed": EXIT_NOT_INSTALLED}
WAIT_STAMP_EVERY = 30.0     # and so the longest one request to the daemon waits
CALL_TIMEOUT = 150.0        # the daemon's longest answer: an adapter's start, then a session's first turn
MAX_ANSWER = 16 * 1024 * 1024


class Failure(Exception):
    def __init__(self, message: str, code: int = EXIT_ERROR):
        super().__init__(message)
        self.code = code


def call(name: str, asked: dict, timeout: float = CALL_TIMEOUT) -> dict:
    """POST /v1/<name> to the daemon; its answer, or a Failure with the exit code its refusal maps to."""
    connection = http.client.HTTPConnection("127.0.0.1", agents_port(), timeout=timeout)
    try:
        connection.request("POST", f"/v1/{name}", body=json.dumps(asked).encode(),
                           headers={"Content-Type": "application/json"})
        response = connection.getresponse()
        body = response.read(MAX_ANSWER)
    except ConnectionRefusedError:
        raise Failure("the agents daemon is not running") from None
    except (socket.timeout, TimeoutError):
        raise Failure("the agents daemon did not answer in time") from None
    except (OSError, http.client.HTTPException) as exc:
        raise Failure(f"the agents daemon could not be asked ({type(exc).__name__})") from None
    finally:
        connection.close()
    try:
        answer = json.loads(body)
    except ValueError:
        raise Failure(f"the agents daemon answered {response.status} without JSON") from None
    if response.status != 200:
        error = answer.get("error") if isinstance(answer, dict) else None
        if not isinstance(error, dict):
            raise Failure(f"the agents daemon answered {response.status}")
        raise Failure(" ".join(str(error.get("message") or "refused").split()),
                      EXIT_OF.get(error.get("code"), EXIT_ERROR))
    if not isinstance(answer, dict):
        raise Failure("the agents daemon's answer is not a JSON object")
    return answer


def _emit(value) -> None:
    sys.stdout.write(json.dumps(value, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def _message(words: "list[str]") -> str:
    message = " ".join(words)
    if not message.strip():
        raise Failure("give the message after --", EXIT_USAGE)
    return message


def _given(**values) -> dict:
    return {key: value for key, value in values.items() if value is not None and value is not False}


# ─── the calls ──────────────────────────────────────────────────────────────

def cmd_list(args) -> int:
    _emit(call("list", _given(agent=args.agent, cwd=args.cwd, state=args.state, limit=args.limit)))
    return 0


def cmd_start(args) -> int:
    _emit(call("start", _given(agent=args.agent, cwd=args.cwd, message=_message(args.message))))
    return 0


def cmd_send(args) -> int:
    _emit(call("send", {"session": args.session, "message": _message(args.message)}))
    return 0


def cmd_wait(args) -> int:
    """Waits a piece at a time, stamping activity before each: a request is never longer than 30 s, so
    the stamps keep coming however long the wait. Time is counted per piece, at most the piece and a
    second, so a machine restored with its clock moved on does not end a wait at once."""
    if not math.isfinite(args.timeout) or args.timeout < 0:
        raise Failure("--timeout must be a number of seconds, 0 or more", EXIT_USAGE)
    remaining = args.timeout
    while True:
        activity.touch()
        piece = min(remaining, WAIT_STAMP_EVERY)
        began = time.monotonic()
        result = call("wait", {"session": args.session, "timeout": piece}, timeout=piece + CALL_TIMEOUT)
        remaining -= min(max(time.monotonic() - began, 0.0), piece + 1.0)
        if not result.get("timed_out") or remaining <= 0:
            _emit(result)
            return 0


def cmd_stop(args) -> int:
    _emit(call("stop", {"session": args.session}))
    return 0


def cmd_read(args) -> int:
    _emit(call("read", _given(session=args.session, turn=args.turn, steps=args.steps, step=args.step,
                              search=args.search, offset=args.offset, limit=args.limit)))
    return 0


# ─── command line ───────────────────────────────────────────────────────────

class _Parser(argparse.ArgumentParser):
    """Usage errors as one line, exit 2."""

    def error(self, message: str):
        sys.stderr.write(f"gc-agent: {' '.join(message.split())}\n")
        sys.exit(EXIT_USAGE)


def _parser() -> argparse.ArgumentParser:
    parser = _Parser(prog="gc-agent", description="The coding agents of a GraphCore machine.")
    commands = parser.add_subparsers(dest="subcommand", required=True, metavar="COMMAND",
                                     parser_class=_Parser)

    listing = commands.add_parser("list", help="the coding agents, and the sessions newest first")
    listing.add_argument("--agent")
    listing.add_argument("--cwd")
    listing.add_argument("--state", choices=("idle", "working", "needs_input", "failed"))
    listing.add_argument("--limit", type=int, help="at most this many sessions (default 10, at most 50)")
    listing.set_defaults(run=cmd_list)

    start = commands.add_parser("start", help="start a session and its first turn")
    start.add_argument("--agent", help="default claude")
    start.add_argument("--cwd", help="the session's folder (default /workspace)")
    start.add_argument("message", nargs="+", metavar="MESSAGE", help="the message, after --")
    start.set_defaults(run=cmd_start)

    send = commands.add_parser("send", help="start a session's next turn")
    send.add_argument("--session", required=True)
    send.add_argument("message", nargs="+", metavar="MESSAGE", help="the message, after --")
    send.set_defaults(run=cmd_send)

    wait = commands.add_parser("wait", help="the turn's result, when it ends or after the timeout")
    wait.add_argument("--session", required=True)
    wait.add_argument("--timeout", required=True, type=float, metavar="SECONDS")
    wait.set_defaults(run=cmd_wait)

    stop = commands.add_parser("stop", help="cancel the turn in progress")
    stop.add_argument("--session", required=True)
    stop.set_defaults(run=cmd_stop)

    read = commands.add_parser("read", help="one level of a session")
    read.add_argument("--session", required=True)
    read.add_argument("--turn", type=int)
    read.add_argument("--steps", action="store_true")
    read.add_argument("--step", type=int)
    read.add_argument("--search")
    read.add_argument("--offset", type=int)
    read.add_argument("--limit", type=int)
    read.set_defaults(run=cmd_read)
    return parser


def main(argv: "list[str] | None" = None) -> int:
    args = _parser().parse_args(argv)
    try:
        return args.run(args)
    except Failure as failure:
        sys.stderr.write(f"gc-agent: {failure}\n")
        return failure.code
    except BrokenPipeError:
        return EXIT_ERROR
    except Exception as exc:
        sys.stderr.write(f"gc-agent: internal error ({type(exc).__name__})\n")
        return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
