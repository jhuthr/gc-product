"""The machine's /etc/gitconfig: git signs in to GitHub over HTTPS with GH_TOKEN, and with nothing else."""
import os
import shutil
import subprocess
from pathlib import Path

import pytest

# In the image it is /etc/gitconfig; in a checkout, base/gitconfig beside gcd.
INSTALLED = Path('/etc/gitconfig')
CHECKOUT = Path(__file__).resolve().parents[2] / 'base' / 'gitconfig'
CONFIG = INSTALLED if INSTALLED.is_file() and 'x-access-token' in INSTALLED.read_text() else CHECKOUT

pytestmark = [
    pytest.mark.skipif(shutil.which('git') is None, reason='needs git'),
    # An image built before the helper was, with no checkout beside it to read it from.
    pytest.mark.skipif(not CONFIG.is_file(), reason='no gitconfig with the GitHub helper here'),
]


def fill(url: str, **env: str) -> str:
    """What git's credential helpers give for `url`, asking nothing of a person."""
    environment = {
        'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'HOME': '/nonexistent', 'GIT_CONFIG_SYSTEM': str(CONFIG),
        'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_TERMINAL_PROMPT': '0', 'GIT_ASKPASS': 'true', **env,
    }
    protocol, _, rest = url.partition('://')
    host, _, path = rest.partition('/')
    done = subprocess.run(['git', 'credential', 'fill'], input=f'protocol={protocol}\nhost={host}\npath={path}\n\n',
                          capture_output=True, text=True, env=environment, timeout=10)
    return done.stdout


def test_github_over_https_signs_in_with_gh_token():
    given = fill('https://github.com/acme/private.git', GH_TOKEN='dtns_placeholder')

    assert 'username=x-access-token\n' in given
    assert 'password=dtns_placeholder\n' in given


def test_without_gh_token_the_helper_gives_nothing():
    assert 'x-access-token' not in fill('https://github.com/acme/private.git')


def test_another_host_never_gets_the_token():
    assert 'dtns_placeholder' not in fill('https://gitlab.com/acme/private.git', GH_TOKEN='dtns_placeholder')
