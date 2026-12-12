"""The provider contract on real Daytona machines.

`DAYTONA_TEST_IMAGE` names the image to start them from, as the Daytona project
knows it: the base image, which has `gc-run`."""
import os
from unittest import skipUnless

from sandbox.providers.contract import ProviderContract
from sandbox.providers.port import MachineSpec
from sandbox.tests.support import AsyncTestCase

KEY = os.environ.get('DAYTONA_TEST_API_KEY')
IMAGE = os.environ.get('DAYTONA_TEST_IMAGE', 'gc-sandbox-base-6')
REGION = os.environ.get('DAYTONA_TEST_REGION') or os.environ.get('SANDBOX_DAYTONA_REGION') or 'us'


@skipUnless(KEY, 'DAYTONA_TEST_API_KEY is not set')
class DaytonaContractTests(ProviderContract, AsyncTestCase):
    poll_seconds = 1
    list_seconds = 30

    def make_provider(self):
        from sandbox.providers.daytona import DaytonaProvider

        return DaytonaProvider(KEY, {'region': REGION})

    def spec(self) -> MachineSpec:
        return MachineSpec(image=IMAGE, vcpu=2, memory_gib=1, disk_gib=10)
