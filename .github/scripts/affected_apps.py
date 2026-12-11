"""Which apps' backend tests a change needs, for the Tests workflow.

Reads the changed files, one path per line, on stdin. Writes `apps`, a JSON list of
app names, and `labels`, the `manage.py test` labels (empty for the whole suite), to
$GITHUB_OUTPUT, or prints them when it is not set.

- A file under `apps/<app>/` affects that app, except its `react_frontend/`. The rest of
  the app's folder counts: a backend reads siblings of `backend/` (Diagrams its
  `checker/`, Sandbox its `image/`).
- A file under `packages/<package>/` affects the apps that depend on that package.
- An app that depends on an affected app, as its `backend/pyproject.toml` lists, is
  affected too. GraphCore's test runner refuses an import an app does not list, so
  the lists are complete.
- Anything shared by every app's tests runs everything: the project's backend
  (settings, `requirements.txt` and its pins) and this workflow and script.
- `--all` runs everything: the workflow passes it when it cannot tell what changed.

Usage: git diff --name-only BASE HEAD | python3 .github/scripts/affected_apps.py
"""
import json
import os
import re
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EVERYTHING = ('backend/', '.github/workflows/tests.yml', '.github/scripts/affected_apps.py')


def _project(pyproject: Path) -> tuple[str, list[str]]:
    project = tomllib.loads(pyproject.read_text())['project']
    return _normal(project['name']), [_normal(re.split(r'[\s<>=!~;\[]', d, maxsplit=1)[0])
                                      for d in project.get('dependencies', [])]


def _normal(name: str) -> str:
    return re.sub(r'[-_.]+', '-', name).lower()


def units(root: Path = ROOT) -> tuple[dict[str, str], dict[str, str], dict[str, list[str]]]:
    """Apps by folder name to distribution name, packages likewise, and each distribution's dependencies."""
    apps, packages, depends = {}, {}, {}
    for kind, found in (('apps', apps), ('packages', packages)):
        for pyproject in sorted(root.glob(f'{kind}/*/backend/pyproject.toml' if kind == 'apps' else f'{kind}/*/pyproject.toml')):
            folder = pyproject.relative_to(root / kind).parts[0]
            name, deps = _project(pyproject)
            found[folder] = name
            depends[name] = deps
    return apps, packages, depends


def affected(changed: list[str], root: Path = ROOT) -> list[str] | None:
    """The affected apps' folder names, sorted, or None when everything is."""
    apps, packages, depends = units(root)
    touched: set[str] = set()
    for path in changed:
        if path.startswith(EVERYTHING):
            return None
        parts = path.split('/')
        if len(parts) > 2 and parts[0] == 'apps' and parts[1] in apps and parts[2] != 'react_frontend':
            touched.add(apps[parts[1]])
        elif len(parts) > 2 and parts[0] == 'packages' and parts[1] in packages:
            touched.add(packages[parts[1]])
    grew = True
    while grew:  # whatever depends on something touched is touched, to any depth
        grew = False
        for name, deps in depends.items():
            if name not in touched and touched.intersection(deps):
                touched.add(name)
                grew = True
    return sorted(folder for folder, name in apps.items() if name in touched)


def main() -> None:
    every = sorted(units()[0])
    found = None if '--all' in sys.argv else affected([line.strip() for line in sys.stdin if line.strip()])
    apps = every if found is None else found
    outputs = {'apps': json.dumps(apps), 'labels': '' if found is None else ' '.join(found)}
    lines = ''.join(f'{key}={value}\n' for key, value in outputs.items())
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
            out.write(lines)
    sys.stdout.write(lines)


if __name__ == '__main__':
    main()
