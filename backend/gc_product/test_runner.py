"""The project's test runner: GraphCore's, made safe for `manage.py test --parallel` on Python 3.14."""
import multiprocessing

from graphcore.public.testing import GraphCoreTestRunner


class TestRunner(GraphCoreTestRunner):
    def __init__(self, *args, **kwargs):
        # Python 3.14 starts worker processes with forkserver on Linux. Django 5.2's parallel runner sets up
        # only workers started by fork or spawn, so under forkserver every worker fails with "Apps aren't loaded
        # yet". Use spawn where the default is neither; where it is fork (Python 3.13 on Linux), keep it.
        if multiprocessing.get_all_start_methods()[0] not in ('fork', 'spawn'):
            multiprocessing.set_start_method('spawn', force=True)
        super().__init__(*args, **kwargs)
