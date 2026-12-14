"""
gcd.journal: the Agents daemon's own record of a session, and the bounded
reads that are answered from it.

Two files a session, under <state dir>/agents/<agent>/:

  <session id>.jsonl  one JSON object a line, in the order things happened:
      {"t":"session","agent","id","cwd","title","mode","at"}       once, first
      {"t":"turn","turn","via","message","at","images"}            a turn starts; `images` [{"mime","ref"}]
      {"t":"step","turn","step","kind","title","status","note","files",
       "plan","refs":{"text"|"input"|"output"|"diffs":[offset,bytes]},
       "chars":{...},"at","took"}                                  a step; the last line for a number counts
      {"t":"end","turn","ended","error","took","reply","at"}       a turn ends; `reply` is a step number
      {"t":"mode","mode"}                                          the session's mode changed
      {"t":"title","title"}                                        the agent named the session
      {"t":"options","options":{id: value}}                        the settings a person chose (model, effort, mode…)
      {"t":"usage","usage":{"used","size","cost"}}                 the context used, after a turn
  <session id>.data   what the steps said, took and gave, end to end. A step's
      line says where each is (`refs`), so the lines stay small: listing a
      turn's steps reads no step's output.

A session id is the coding agent's own, so it is quoted before it names a file.

Every read here has a fixed bound (the constants below), whatever the coding
agent said: a list is cut to its bound and says how many there are, a line is
cut at LINE_CHARS, and what is kept of one input or output at MAX_BODY. The
shapes are PROTOCOL.md's (gc-agent, Agents WebSocket).
"""
import json
import os
import time
import urllib.parse

from . import state_dir

OVERVIEW_TURNS = 10      # turns in an overview
MESSAGE_LINES = 20       # lines of a turn's message at the turn level (the whole of it is step 0)
REPLY_LINES = 200        # lines of a reply
STEP_ROWS = 50           # rows of a turn's steps
STEP_LINES = 200         # lines of one step
MATCHES = 20             # rows of a search
LINE_CHARS = 2000        # one line
REPLY_CHARS = 4096       # the reply in a turn result
FIRST_LINE = 160         # a message's or reply's first line in an overview
STEP_TITLE = 120         # a step's title
SESSION_TITLE = 80
MAX_BODY = 1024 * 1024   # characters kept of one text, input or output
MAX_MESSAGE = 65536      # characters of one message
WINDOW_BODY = 16384      # characters of one input, output or side of a diff sent to a window
WINDOW_TURNS = 20        # turns in one page of a window's history
OUTPUT_LINE = "--- output ---"
CUT_NOTE = "\n[cut here: the rest was not kept]"

TEXT_KINDS = ("said", "thought", "plan")
CHANGING_KINDS = ("edit", "delete", "move")
BODIES = ("text", "input", "output", "diffs")


class ReadError(Exception):
    """A read that names something the session does not have: a usage error, with the valid range."""


def agents_dir() -> str:
    return os.path.join(state_dir(), "agents")


def file_name(session_id: str) -> str:
    """The agent's session id as a file name: nothing in it is a path."""
    return urllib.parse.quote(session_id, safe="").replace(".", "%2E")


def first_line(text: "str | None", limit: int) -> str:
    for line in (text or "").splitlines():
        line = line.strip()
        if line:
            return cut(line, limit)
    return ""


def cut(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit - 1] + "…"


def lines_of(text: "str | None") -> "list[str]":
    """A text as lines, each within LINE_CHARS."""
    if not text:
        return []
    return [line if len(line) <= LINE_CHARS else line[:LINE_CHARS] + "…" for line in text.split("\n")]


class Step:
    """One thing the coding agent did. Its texts are here while they are being
    made and in the data file (`refs`) afterwards."""

    def __init__(self, number: int, kind: str, title: str = "", status: str = "running"):
        self.number = number
        self.kind = kind
        self.title = title
        self.status = status
        self.note: "str | None" = None
        self.files: "list[str]" = []
        self.plan: "list[dict] | None" = None
        self.live: "dict[str, str]" = {}        # body name -> text not written yet
        self.refs: "dict[str, list[int]]" = {}  # body name -> [offset, bytes] in the data file
        self.chars: "dict[str, int]" = {}
        self.at: "float | None" = None          # when it started, if it was seen live
        self.took: "float | None" = None        # seconds, once it is done
        self.dirty = True

    def set(self, name: str, text: "str | None") -> None:
        if text is None:
            return
        if len(text) > MAX_BODY:
            text = text[:MAX_BODY] + CUT_NOTE
        self.live[name] = text
        self.chars[name] = len(text)
        self.dirty = True

    def append(self, name: str, more: str) -> None:
        have = self.live.get(name, "")
        if len(have) > MAX_BODY:
            return
        self.set(name, have + more)

    def row(self) -> dict:
        return {"step": self.number, "kind": self.kind, "title": self.title, "status": self.status,
                "note": self.note}


class Turn:
    def __init__(self, number: int, via: str, message: str, started_at: float):
        self.number = number
        self.via = via
        self.message = message
        self.started_at = started_at
        self.ended: "str | None" = None
        self.error: "str | None" = None
        self.took: "int | None" = None
        self.reply: "int | None" = None      # the number of the step that is the reply
        self.steps: "list[Step]" = []
        self.images: "list[dict]" = []       # {"mime", "ref"}: the images sent with the message

    def step(self, number: int) -> "Step | None":
        return self.steps[number - 1] if 1 <= number <= len(self.steps) else None

    def did(self) -> dict:
        kinds: "dict[str, int]" = {}
        failed = 0
        changed: "list[str]" = []
        for step in self.steps:
            kinds[step.kind] = kinds.get(step.kind, 0) + 1
            if step.kind == "execute" and step.status == "failed":
                failed += 1
            if step.kind in CHANGING_KINDS and step.status != "failed":
                changed.extend(path for path in step.files if path not in changed)
        return {"steps": len(self.steps), "kinds": kinds, "failed": failed,
                "changed": changed[:3], "changed_more": max(len(changed) - 3, 0)}


class Journal:
    """One session's turns and steps, in memory and in its two files."""

    def __init__(self, agent: str, session_id: str, cwd: str = "", title: str = "", mode: str = "auto"):
        self.agent = agent
        self.session_id = session_id
        self.cwd = cwd
        self.title = title
        self.mode = mode
        self.turns: "list[Turn]" = []
        self.options: "dict[str, str | bool]" = {}   # the settings a person chose, kept for the next start
        self.usage: "dict | None" = None
        self.updated_at = 0.0
        self.written = False     # whether the files exist
        base = os.path.join(agents_dir(), agent, file_name(session_id))
        self.path, self.data_path = base + ".jsonl", base + ".data"

    # ─── writing ────────────────────────────────────────────────────────────

    def _line(self, record: dict) -> None:
        if not self.written:
            os.makedirs(os.path.dirname(self.path), mode=0o700, exist_ok=True)
            self.written = True
            if not os.path.exists(self.path):
                self._line({"t": "session", "agent": self.agent, "id": self.session_id, "cwd": self.cwd,
                            "title": self.title, "mode": self.mode, "at": int(time.time())})
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try:
            os.write(fd, (json.dumps(record, separators=(",", ":"), ensure_ascii=False) + "\n").encode())
        finally:
            os.close(fd)

    def _put(self, text: str) -> "list[int]":
        data = text.encode("utf-8", "replace")
        fd = os.open(self.data_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try:
            offset = os.lseek(fd, 0, os.SEEK_END)
            os.write(fd, data)
        finally:
            os.close(fd)
        return [offset, len(data)]

    def create(self) -> None:
        """Write the session's first line, so that it is listed before it has a turn."""
        if not self.written:
            self._line({"t": "mode", "mode": self.mode})

    def start_turn(self, via: str, message: str, at: "float | None" = None,
                   images: "list[dict] | None" = None) -> Turn:
        """*images*: {"mime", "data"} with data in base64, kept in the data file."""
        at = time.time() if at is None else at
        turn = Turn(len(self.turns) + 1, via, cut(message, MAX_MESSAGE), at)
        self.turns.append(turn)
        if not self.title:
            self.title = first_line(message, SESSION_TITLE) or ("Image" if images else "")
        self.updated_at = at
        record = {"t": "turn", "turn": turn.number, "via": via, "message": turn.message, "at": int(at)}
        if images:
            os.makedirs(os.path.dirname(self.data_path), mode=0o700, exist_ok=True)
            turn.images = [{"mime": image["mime"], "ref": self._put(image["data"])} for image in images]
            record["images"] = turn.images
        self._line(record)
        return turn

    def image(self, turn: Turn, index: int) -> "tuple[str, str] | None":
        """(mime, base64 data) of one of the images sent with a turn's message."""
        if not 0 <= index < len(turn.images):
            return None
        image = turn.images[index]
        try:
            with open(self.data_path, "rb") as f:
                f.seek(image["ref"][0])
                data = f.read(image["ref"][1])
        except (OSError, KeyError, IndexError, TypeError):
            return None
        return str(image["mime"]), data.decode("ascii", "replace")

    def new_step(self, turn: Turn, kind: str, title: str = "", status: str = "running",
                 at: "float | None" = None) -> Step:
        step = Step(len(turn.steps) + 1, kind, title, status)
        step.at = at
        turn.steps.append(step)
        return step

    def write_step(self, turn: Turn, step: Step) -> None:
        """Put what the step holds in the files, and let go of it here."""
        if not step.dirty:
            return
        if step.at is not None and step.took is None and step.status != "running":
            step.took = round(max(time.time() - step.at, 0.0), 1)
        if step.kind in ("said", "thought"):
            step.title = first_line(step.live.get("text"), STEP_TITLE) or step.title
        for name, text in step.live.items():
            step.refs[name] = self._put(text)
        step.live = {}
        step.dirty = False
        self._line({"t": "step", "turn": turn.number, "step": step.number, "kind": step.kind, "title": step.title,
                    "status": step.status, "note": step.note, "files": step.files, "plan": step.plan,
                    "refs": step.refs, "chars": step.chars, "at": step.at, "took": step.took})

    def end_turn(self, turn: Turn, ended: str, error: "str | None" = None, took: "int | None" = None,
                 at: "float | None" = None) -> None:
        at = time.time() if at is None else at
        for step in turn.steps:
            if step.status == "running":
                # What was still going when the turn stopped did not finish; an agent that ended its
                # turn without saying how a step went is taken at its word that the turn is done.
                step.status, step.dirty = ("failed" if ended in ("cancelled", "error") else "ok"), True
                if step.status == "failed":
                    step.note = "interrupted"
            self.write_step(turn, step)
        said = [step.number for step in turn.steps if step.kind == "said"]
        turn.ended, turn.error, turn.reply = ended, error, (said[-1] if said else None)
        turn.took = max(int(at - turn.started_at), 0) if took is None else took
        self.updated_at = at
        self._line({"t": "end", "turn": turn.number, "ended": ended, "error": error, "took": turn.took,
                    "reply": turn.reply, "at": int(at)})

    def set_mode(self, mode: str) -> None:
        self.mode = mode
        self._line({"t": "mode", "mode": mode})

    def set_title(self, title: str) -> None:
        self.title = first_line(title, SESSION_TITLE)
        self._line({"t": "title", "title": self.title})

    def set_options(self, options: "dict[str, str | bool]") -> None:
        self.options = dict(options)
        self._line({"t": "options", "options": self.options})

    def set_usage(self, usage: "dict | None") -> None:
        self.usage = usage
        self._line({"t": "usage", "usage": usage})

    # ─── reading the files ──────────────────────────────────────────────────

    def body(self, step: Step, name: str, limit: "int | None" = None) -> "str | None":
        """One of a step's texts, whole or its first *limit* characters; None if it has none."""
        if name in step.live:
            text = step.live[name]
            return text if limit is None else text[:limit]
        ref = step.refs.get(name)
        if not ref:
            return None
        try:
            with open(self.data_path, "rb") as f:
                f.seek(ref[0])
                # Four bytes a character at most: enough to hold *limit* of them.
                data = f.read(ref[1] if limit is None else min(ref[1], limit * 4))
        except OSError:
            return None
        text = data.decode("utf-8", "replace")
        return text if limit is None else text[:limit]

    @classmethod
    def load(cls, path: str) -> "Journal | None":
        """The journal in *path*, or None if it does not start as one. A turn its
        daemon did not see the end of (the machine was killed) is ended here."""
        journal = None
        try:
            with open(path, encoding="utf-8", errors="replace") as f:
                for raw in f:
                    try:
                        record = json.loads(raw)
                        kind = record["t"]
                    except (ValueError, KeyError, TypeError):
                        continue
                    if journal is None:
                        if kind != "session":
                            return None
                        journal = cls(str(record["agent"]), str(record["id"]), str(record.get("cwd") or ""),
                                      str(record.get("title") or ""), str(record.get("mode") or "auto"))
                        journal.written = True
                        journal.updated_at = float(record.get("at") or 0)
                        continue
                    try:
                        journal._apply(kind, record)
                    except (KeyError, ValueError, TypeError, IndexError):
                        continue
        except OSError:
            return None
        if journal is not None and journal.path != path:
            return None  # a file that is not where its own first line says it is
        return journal

    def _apply(self, kind: str, record: dict) -> None:
        if kind == "mode":
            self.mode = "ask" if record["mode"] == "ask" else "auto"
        elif kind == "title":
            self.title = str(record["title"])
        elif kind == "options":
            self.options = {str(key): value for key, value in dict(record["options"]).items()
                            if isinstance(value, (str, bool))}
        elif kind == "usage":
            self.usage = record["usage"] if isinstance(record["usage"], dict) else None
        elif kind == "turn":
            turn = Turn(len(self.turns) + 1, str(record["via"]), str(record["message"]), float(record["at"]))
            turn.images = [image for image in record.get("images") or []
                           if isinstance(image, dict) and isinstance(image.get("ref"), list)]
            self.turns.append(turn)
            self.title = self.title or first_line(turn.message, SESSION_TITLE)
            self.updated_at = turn.started_at
        elif kind == "step":
            turn = self.turns[int(record["turn"]) - 1]
            number = int(record["step"])
            if number == len(turn.steps) + 1:
                turn.steps.append(Step(number, "other"))
            step = turn.steps[number - 1]
            step.kind, step.title, step.status = str(record["kind"]), str(record["title"]), str(record["status"])
            step.note, step.files, step.plan = record.get("note"), list(record.get("files") or []), record.get("plan")
            step.refs, step.chars, step.dirty = dict(record.get("refs") or {}), dict(record.get("chars") or {}), False
            step.at, step.took = record.get("at"), record.get("took")
        elif kind == "end":
            turn = self.turns[int(record["turn"]) - 1]
            turn.ended, turn.error = str(record["ended"]), record.get("error")
            turn.took, turn.reply = record.get("took"), record.get("reply")
            self.updated_at = float(record.get("at") or self.updated_at)

    # ─── what a turn amounts to ─────────────────────────────────────────────

    def turn(self, number: "int | None") -> Turn:
        if not self.turns:
            raise ReadError("this session has no turns yet")
        if number is None or not 1 <= number <= len(self.turns):
            raise ReadError(f"turn {number} does not exist: this session has turns 1 to {len(self.turns)}")
        return self.turns[number - 1]

    def reply(self, turn: Turn, limit: "int | None" = None) -> "tuple[str | None, int | None]":
        """(the reply or its first *limit* characters, its whole length); (None, None) without one."""
        step = turn.step(turn.reply) if turn.reply else None
        if step is None:
            return None, None
        return self.body(step, "text", limit) or "", step.chars.get("text", 0)

    def step_lines(self, turn: Turn, step: Step) -> "list[str]":
        if step.kind in TEXT_KINDS:
            return lines_of(self.body(step, "text"))
        lines = lines_of(self.body(step, "input")) + [OUTPUT_LINE] + lines_of(self.body(step, "output"))
        diffs = self.body(step, "diffs")
        return lines + lines_of(render_diffs(diffs)) if diffs else lines

    # ─── the reads: gc-agent read ───────────────────────────────────────────

    def overview(self, summary: dict, offset: int = 0, limit: "int | None" = None) -> dict:
        offset, limit = _page(offset, limit, OVERVIEW_TURNS)
        end = max(len(self.turns) - offset, 0)
        rows = []
        for turn in self.turns[max(end - limit, 0):end]:
            reply, _ = self.reply(turn, FIRST_LINE * 4)
            rows.append({"turn": turn.number, "via": turn.via, "message": first_line(turn.message, FIRST_LINE),
                         "reply": None if reply is None else first_line(reply, FIRST_LINE),
                         "did": turn.did(), "ended": turn.ended, "took": turn.took})
        return {"level": "session", **summary, "total": len(self.turns), "offset": offset, "turns": rows}

    def read_turn(self, session: str, number: int, offset: int = 0, limit: "int | None" = None) -> dict:
        turn = self.turn(number)
        offset, limit = _page(offset, limit, REPLY_LINES)
        message = lines_of(turn.message)
        reply = lines_of(self.reply(turn)[0])
        return {"level": "turn", "session": session, "turn": turn.number, "via": turn.via, "ended": turn.ended,
                "error": turn.error, "took": turn.took, "did": turn.did(),
                "message": {"lines": message[:MESSAGE_LINES], "total": len(message)},
                "reply": {"lines": reply[offset:offset + limit], "total": len(reply), "offset": offset}}

    def read_steps(self, session: str, number: int, offset: int = 0, limit: "int | None" = None) -> dict:
        turn = self.turn(number)
        offset, limit = _page(offset, limit, STEP_ROWS)
        return {"level": "steps", "session": session, "turn": turn.number, "total": len(turn.steps),
                "offset": offset, "steps": [self._row(step) for step in turn.steps[offset:offset + limit]]}

    def read_step(self, session: str, number: int, which: int, offset: int = 0, limit: "int | None" = None) -> dict:
        turn = self.turn(number)
        offset, limit = _page(offset, limit, STEP_LINES)
        if which == 0:
            lines = lines_of(turn.message)
            row = _message_row(turn)
            files: "list[str]" = []
        else:
            step = turn.step(which)
            if step is None:
                raise ReadError(f"step {which} does not exist: turn {turn.number} has steps 0 to {len(turn.steps)}")
            lines, row, files = self.step_lines(turn, step), self._row(step), step.files
        return {"level": "step", "session": session, "turn": turn.number, "step": which, "kind": row["kind"],
                "title": row["title"], "status": row["status"], "files": files,
                "lines": lines[offset:offset + limit], "total": len(lines), "offset": offset}

    def search(self, session: str, query: str, number: "int | None" = None) -> dict:
        if not query:
            raise ReadError("--search needs some text")
        needle = query.lower()
        turns = [self.turn(number)] if number is not None else self.turns
        matches, more = [], 0
        for turn in turns:
            rows = [(_message_row(turn), [turn.message])]
            rows += [(self._row(step), None) for step in turn.steps]
            for position, (row, texts) in enumerate(rows):
                if texts is None:
                    step = turn.steps[position - 1]
                    texts = [row["title"], *(self.body(step, name) or "" for name in BODIES)]
                if any(needle in text.lower() for text in texts):
                    if len(matches) < MATCHES:
                        matches.append({"turn": turn.number, **row})
                    else:
                        more += 1
        return {"level": "search", "session": session, "turn": number, "query": query, "more": more,
                "matches": matches}

    def _row(self, step: Step) -> dict:
        row = step.row()
        if step.kind in ("said", "thought") and "text" in step.live:
            row["title"] = first_line(step.live["text"], STEP_TITLE)
        row["title"] = cut(row["title"], STEP_TITLE)
        return row

    # ─── the shapes a window is sent ────────────────────────────────────────

    def window_step(self, step: Step) -> dict:
        """A step as the Agents window gets it: its texts cut at WINDOW_BODY."""
        was_cut = False

        def part(name: str) -> "str | None":
            nonlocal was_cut
            text = self.body(step, name, WINDOW_BODY)
            was_cut = was_cut or step.chars.get(name, 0) > WINDOW_BODY
            return text

        diffs = None
        raw = self.body(step, "diffs")
        if raw:
            diffs = []
            for diff in _diffs(raw):
                sides = {}
                for side in ("old", "new"):
                    text = diff.get(side)
                    if isinstance(text, str) and len(text) > WINDOW_BODY:
                        text, was_cut = text[:WINDOW_BODY], True
                    sides[side] = text
                diffs.append({"path": diff.get("path"), **sides})
        return {**self._row(step), "text": part("text"), "input": part("input"), "output": part("output"),
                "files": step.files, "diffs": diffs, "plan": step.plan, "cut": was_cut,
                "at": int(step.at) if step.at else None, "took": step.took}

    def window_turn(self, turn: Turn, steps: bool = True) -> dict:
        return {"turn": turn.number, "via": turn.via, "message": turn.message, "started_at": int(turn.started_at),
                "ended": turn.ended, "error": turn.error, "took": turn.took,
                "images": [{"mime": image.get("mime")} for image in turn.images],
                "steps": [self.window_step(step) for step in turn.steps] if steps else []}

    def history(self, before: "int | None" = None) -> "tuple[list[dict], int]":
        """(the WINDOW_TURNS turns before turn *before*, or the last ones; how many are earlier still)."""
        end = len(self.turns) if before is None else min(max(before - 1, 0), len(self.turns))
        start = max(end - WINDOW_TURNS, 0)
        return [self.window_turn(turn) for turn in self.turns[start:end]], start


def _page(offset, limit, most: int) -> "tuple[int, int]":
    offset = 0 if offset is None else offset
    if offset < 0:
        raise ReadError("--offset cannot be negative")
    if limit is not None and limit < 1:
        raise ReadError("--limit must be at least 1")
    return offset, most if limit is None else min(limit, most)


def _message_row(turn: Turn) -> dict:
    return {"step": 0, "kind": "message", "title": first_line(turn.message, STEP_TITLE), "status": "ok",
            "note": None}


def _diffs(raw: str) -> "list[dict]":
    try:
        value = json.loads(raw)
    except ValueError:
        return []
    return [diff for diff in value if isinstance(diff, dict)] if isinstance(value, list) else []


def render_diffs(raw: str) -> str:
    """An edit's diffs as text, for a reader of lines: each file's old lines, then its new ones."""
    out = []
    for diff in _diffs(raw):
        out.append(f"--- {diff.get('path')}")
        old, new = diff.get("old"), diff.get("new")
        if isinstance(old, str):
            out.extend("-" + line for line in old.split("\n"))
        if isinstance(new, str):
            out.extend("+" + line for line in new.split("\n"))
    return "\n".join(out)


def load_all() -> "list[Journal]":
    """Every journal in the state directory."""
    found = []
    try:
        agents = sorted(os.listdir(agents_dir()))
    except OSError:
        return found
    for agent in agents:
        folder = os.path.join(agents_dir(), agent)
        try:
            names = sorted(os.listdir(folder))
        except OSError:
            continue
        for name in names:
            if name.endswith(".jsonl"):
                journal = Journal.load(os.path.join(folder, name))
                if journal is not None and journal.agent == agent:
                    found.append(journal)
    return found
