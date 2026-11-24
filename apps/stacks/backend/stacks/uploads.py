"""Naming a document uploaded from a file (STACKS_TDD.md, Uploading a file). Pure: no I/O."""
import re

HEADING = re.compile(r'^#[ \t]+(.+?)[ \t]*#*[ \t]*$')
FENCE = re.compile(r'^[ \t]{0,3}(```|~~~)')
EXTENSION = re.compile(r'\.(md|markdown|mdown|mkd|txt)$', re.IGNORECASE)


def title_of(filename: str, body: str) -> str:
    """The file's first level-one heading outside a code block, else its name
    without folders or extension, with `-` and `_` read as spaces."""
    fenced = False
    for line in body.splitlines():
        if FENCE.match(line):
            fenced = not fenced
            continue
        found = None if fenced else HEADING.match(line)
        if found and found.group(1).strip():
            return found.group(1).strip()[:255]
    stem = EXTENSION.sub('', re.split(r'[\\/]', filename)[-1])
    return re.sub(r'\s+', ' ', re.sub(r'[-_]+', ' ', stem)).strip()[:255] or 'Untitled'
