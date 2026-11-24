"""Exact-text edits to a text field (STACKS_TDD.md, Editing a body), shared by Stacks and Diagrams. Pure: no I/O."""
from graphcore.public.errors import Conflict


def apply_edits(body: str, edits: list[dict]) -> str:
    """Apply `edits` in order, each to the result of the one before, or raise
    `Conflict` naming the first edit whose `old` does not occur as it requires."""
    for index, edit in enumerate(edits):
        old, new = edit['old'], edit['new']
        found = body.count(old)
        if edit.get('replace_all'):
            if found == 0:
                raise Conflict(f"Edit {index}: the text to replace was not found", edit=index, occurrences=0)
            body = body.replace(old, new)
        else:
            if found != 1:
                raise Conflict(
                    f"Edit {index}: the text to replace occurs {found} times, not once; "
                    + ("quote more of the surrounding text" if found else "quote it exactly as the body has it"),
                    edit=index, occurrences=found,
                )
            body = body.replace(old, new, 1)
    return body
