"""The app's machine images as a provider's builder takes them: one build
context holding one Dockerfile of one stage. A provider's builder sees neither
this machine's local images nor build arguments, and builds on exactly one
image, so an image that builds on the base image gets the base image's
instructions written before its own. A builder also has one Dockerfile
frontend, its own, so a `# syntax=` line is left out: the Dockerfiles here use
nothing a newer frontend adds."""
from __future__ import annotations

import fnmatch
import functools
import hashlib
import json
import re
import shlex
import shutil
from pathlib import Path

# apps/sandbox/image, beside the backend package in a checkout.
IMAGE_DIR = Path(__file__).resolve().parents[2] / 'image'
BASE = 'base'
# The Dockerfile `prepare` writes at the root of the context.
DOCKERFILE = 'Dockerfile.gc'
# What never enters a build: the image directory's .dockerignore says the same.
IGNORED = ('__pycache__', '.pytest_cache', '*.pyc', '.DS_Store')
# How much of the content hash an image's name carries.
HASH_LENGTH = 12

_FROM = re.compile(r'^\s*FROM\s+(?P<image>\S+)(?:\s+AS\s+(?P<name>\S+))?\s*$', re.IGNORECASE)
_ON_BASE = re.compile(r'^\s*FROM\s+\$\{?BASE\}?\s*$', re.IGNORECASE)
_BASE_ARG = re.compile(r'^\s*ARG\s+BASE(=|\s|$)', re.IGNORECASE)
_FROM_CONTEXT = re.compile(r'^\s*(COPY|ADD)\s+(?!.*--from=)', re.IGNORECASE)
_SYNTAX = re.compile(r'^#\s*syntax\s*=', re.IGNORECASE)


class NotAnImage(ValueError):
    pass


def available(directory: Path = IMAGE_DIR) -> list[str]:
    """The images the directory can build: each sub-directory with a Dockerfile."""
    if not directory.is_dir():
        return []
    return sorted(child.name for child in directory.iterdir() if (child / 'Dockerfile').is_file())


def dockerfile(what: str, directory: Path = IMAGE_DIR) -> str:
    """The Dockerfile that builds `what` with the image directory as its context."""
    path = directory / what / 'Dockerfile'
    if not path.is_file():
        raise NotAnImage(f"{directory} has no image named {what!r} (it has {', '.join(available(directory)) or 'none'})")
    text = path.read_text()
    if not any(_ON_BASE.match(line) for line in text.splitlines()):
        _one_stage(what, text)
        return '\n'.join(line for line in text.splitlines() if not _SYNTAX.match(line)) + '\n'
    args, stage = _parts(text)
    if not _ON_BASE.match(stage[0]):
        raise NotAnImage(f"{what}/Dockerfile has a stage before the one that builds on the base image: {_ONE}")
    body = stage[1:]
    for line in body:
        if _FROM.match(line) or _ON_BASE.match(line):
            raise NotAnImage(f"{what}/Dockerfile has more than one stage ({line.strip()}): {_ONE}")
        if _FROM_CONTEXT.match(line):
            raise NotAnImage(
                f"{what}/Dockerfile builds on the base image and copies from its own directory ({line.strip()}): "
                "its context is the base image's when a provider builds it",
            )
    base = (directory / BASE / 'Dockerfile').read_text()
    _one_stage(BASE, base)
    base_args, base_stage = _parts(base)
    return '\n'.join([*(line for line in args if not _BASE_ARG.match(line)), *base_args, *base_stage, *body]) + '\n'


_ONE = "a provider's builder takes one FROM"


def _one_stage(what: str, text: str) -> None:
    stages = [line.strip() for line in text.splitlines() if _FROM.match(line)]
    if len(stages) != 1:
        raise NotAnImage(f"{what}/Dockerfile has {len(stages)} stages ({'; '.join(stages)}): {_ONE}")


def _parts(text: str) -> tuple[list[str], list[str]]:
    """The arguments a Dockerfile declares before its first stage, and its lines from that stage on."""
    lines = text.splitlines()
    first = next((index for index, line in enumerate(lines) if _FROM.match(line) or _ON_BASE.match(line)), len(lines))
    return [line for line in lines[:first] if line.strip() and not line.lstrip().startswith('#')], lines[first:]


def prepare(what: str, into: Path, directory: Path = IMAGE_DIR) -> str:
    """Write `what`'s build context into `into`; the path of its Dockerfile there."""
    text = dockerfile(what, directory)
    shutil.copytree(directory, into, dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns(*IGNORED, DOCKERFILE))
    (into / DOCKERFILE).write_text(text)
    return DOCKERFILE


@functools.lru_cache(maxsize=None)
def name(what: str, directory: Path = IMAGE_DIR) -> str:
    """`gc-sandbox-<image>-<hash>`: the name `what` is built under at a provider. The hash covers the
    Dockerfile a provider builds and every file it copies in, so the name changes exactly when the image would,
    and a provider that already has the name has this image. Documentation beside the images is not in it."""
    return f'gc-sandbox-{what}-{content_hash(what, directory)[:HASH_LENGTH]}'


def content_hash(what: str, directory: Path = IMAGE_DIR) -> str:
    text = dockerfile(what, directory)
    digest = hashlib.sha256()
    digest.update(b'Dockerfile\0' + text.encode() + b'\0')
    for path in sorted(_copied(text, directory)):
        relative = path.relative_to(directory).as_posix()
        mode = 'x' if path.stat().st_mode & 0o111 else '-'
        digest.update(f'{relative}\0{mode}\0'.encode() + hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def _copied(text: str, directory: Path) -> set[Path]:
    """The files of the image directory the Dockerfile's COPY and ADD lines take from the build context."""
    files: set[Path] = set()
    for line in _instructions(text):
        match = re.match(r'^\s*(COPY|ADD)\s+(.*)$', line, re.IGNORECASE)
        if match is None:
            continue
        rest = match.group(2).strip()
        words = shlex.split(rest) if not rest.startswith('[') else [str(w) for w in json.loads(rest)]
        flags = [w for w in words if w.startswith('--')]
        if any(flag.startswith('--from') for flag in flags):
            continue
        for source in [w for w in words if not w.startswith('--')][:-1]:
            if '://' in source:
                continue
            found = sorted(directory.glob(source.lstrip('/'))) if any(c in source for c in '*?[') \
                else [directory / source.lstrip('/')]
            found = [each for each in found if each.exists()]
            if not found:
                raise NotAnImage(f"The Dockerfile copies {source}, which the image directory does not have")
            for each in found:
                files.update(_files(each, directory))
    return files


def _instructions(text: str) -> list[str]:
    """The Dockerfile's instructions, each on one line: continuations joined, comments left out."""
    joined, current = [], ''
    for line in text.splitlines():
        if not current and line.lstrip().startswith('#'):
            continue
        if line.rstrip().endswith('\\'):
            current += line.rstrip()[:-1] + ' '
            continue
        joined.append(current + line)
        current = ''
    if current:
        joined.append(current)
    return joined


def _files(path: Path, directory: Path) -> set[Path]:
    if path.is_file():
        return set() if _ignored(path, directory) else {path}
    return {each for each in path.rglob('*') if each.is_file() and not _ignored(each, directory)}


def _ignored(path: Path, directory: Path) -> bool:
    parts = path.relative_to(directory).parts
    return any(fnmatch.fnmatch(part, pattern) for part in parts for pattern in IGNORED)
