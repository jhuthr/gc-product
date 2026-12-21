"""`manage.py sandbox_image --ensure` against a provider whose images a test sets: an image is built
once, a failed one is deleted and built again, and a failed build is tried again before the command
gives up. A deploy runs it, so what it does with each kind of failure decides whether a retry works."""
from io import StringIO
from unittest.mock import AsyncMock, patch

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase

from sandbox.management.commands import sandbox_image
from sandbox.providers.port import ProviderError

NAME = 'gc-sandbox-standard-0123456789ab'
NPM_404 = 'The image gc-sandbox-standard-0123456789ab did not build: npm error 404'


class Building:
    """A provider with one image name that deletes no images: `status` is the project's image of it, and
    each build takes the next outcome from `builds` (an image id, or the message of a build that failed)."""

    name = 'daytona'

    def __init__(self, status=None, builds=('img_1',)):
        self.status, self.builds, self.calls = status, list(builds), []

    async def image_status(self, name, *, wait=False):
        self.calls.append(('status', wait))
        return self.status

    async def build_image(self, context, dockerfile, name, *, on_log=None):
        self.calls.append(('build',))
        outcome = self.builds.pop(0)
        if outcome.startswith('img_'):
            self.status = 'ready'
            return outcome
        self.status = 'failed'      # Daytona keeps the name of a build that failed
        raise ProviderError('refused', outcome, retryable=False)

    async def close(self):
        pass


class Images(Building):
    """One that deletes images too, as Daytona's does."""

    async def delete_image(self, name):
        self.calls.append(('delete',))
        self.status = None


class EnsureTests(SimpleTestCase):
    def setUp(self):
        for target, value in (('sandbox.images.prepare', lambda *args: 'Dockerfile'),):
            patcher = patch(target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.sleep = AsyncMock()
        patcher = patch.object(sandbox_image, '_sleep', self.sleep)
        patcher.start()
        self.addCleanup(patcher.stop)

    def ensure(self, provider) -> str:
        out = StringIO()
        with patch('sandbox.providers.registry.provider', lambda name: provider):
            call_command('sandbox_image', 'standard', '--ensure', '--name', NAME, '--provider', 'daytona', stdout=out)
        return out.getvalue()

    def builds_and_deletes(self, provider):
        return [call[0] for call in provider.calls if call[0] != 'status']

    def test_a_ready_image_is_not_built_again(self):
        provider = Images(status='ready')

        self.assertIn('already at daytona', self.ensure(provider))
        self.assertEqual(self.builds_and_deletes(provider), [])

    def test_an_image_the_project_lacks_is_built(self):
        provider = Images()

        self.assertIn(f'{NAME} is ready (img_1)', self.ensure(provider))
        self.assertEqual(self.builds_and_deletes(provider), ['build'])
        self.sleep.assert_not_awaited()

    def test_an_image_whose_build_failed_is_deleted_and_built_again(self):
        provider = Images(status='failed')

        out = self.ensure(provider)

        self.assertIn('deleting it to build it again', out)
        self.assertEqual(self.builds_and_deletes(provider), ['delete', 'build'])
        self.assertEqual(provider.status, 'ready')

    def test_a_failed_build_is_deleted_and_tried_again_after_a_wait(self):
        provider = Images(builds=(NPM_404, 'img_2'))

        out = self.ensure(provider)

        self.assertIn('Trying again in 30 s (try 2 of 3)', out)
        self.assertIn(f'{NAME} is ready (img_2)', out)
        self.assertEqual(self.builds_and_deletes(provider), ['build', 'delete', 'build'])
        self.assertEqual([call.args for call in self.sleep.await_args_list], [(30,)])

    def test_three_failed_builds_stop_the_command_with_the_last_error(self):
        provider = Images(builds=(NPM_404, NPM_404, NPM_404))

        with self.assertRaises(CommandError) as raised:
            self.ensure(provider)

        self.assertEqual(str(raised.exception), f'{NPM_404} (after 3 tries)')
        self.assertEqual(self.builds_and_deletes(provider), ['build', 'delete', 'build', 'delete', 'build'])
        self.assertEqual([call.args for call in self.sleep.await_args_list], [(30,), (60,)])

    def test_a_failure_with_a_build_still_under_way_is_not_retried(self):
        provider = Images()
        provider.build_image = AsyncMock(side_effect=ProviderError('unavailable', 'timed out', retryable=True))
        statuses = iter([None, 'building'])
        provider.image_status = AsyncMock(side_effect=lambda name, wait=False: next(statuses))

        with self.assertRaises(CommandError) as raised:
            self.ensure(provider)

        self.assertEqual(str(raised.exception), 'timed out')
        self.assertEqual(provider.build_image.await_count, 1)
        self.sleep.assert_not_awaited()

    def test_a_provider_that_deletes_no_images_says_to_delete_it_by_hand(self):
        provider = Building(status='failed')

        with self.assertRaises(CommandError) as raised:
            self.ensure(provider)

        self.assertIn('delete it there to build it again', str(raised.exception))
