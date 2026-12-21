"""`manage.py sandbox_image`: build a machine image in a provider's project."""
import asyncio
import tempfile
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from sandbox import conf, images
from sandbox.providers import registry
from sandbox.providers.port import ProviderError

# A build that fails is tried again: most failures are a download that was briefly missing (a package
# published seconds before, a registry's hiccup). The waits before the second and third tries, in seconds.
BUILD_RETRY_WAITS = (30, 60)
# The statuses of an image whose build failed; the provider keeps its name until it is deleted.
FAILED = ('failed', 'error')


async def _sleep(seconds: float) -> None:
    await asyncio.sleep(seconds)


class Command(BaseCommand):
    help = (
        "Build one of the app's machine images (apps/sandbox/image) in a provider's project. Its name there is "
        "gc-sandbox-<image>-<hash of what it is built from>, the name an image in SANDBOX_IMAGES that builds it asks for, so a "
        "changed image gets a new name and an unchanged one is the image already there. With --ensure, an image "
        "the project already has is not built again, and one whose build failed is deleted and built again. A build that "
        "fails is tried again, up to three times in all."
    )

    def add_arguments(self, parser):
        parser.add_argument('image', nargs='?', help="The image to build: a directory of apps/sandbox/image")
        parser.add_argument('--name', help="The image's name at the provider. Default: named by its content")
        parser.add_argument('--provider', help="Default: the deployment's provider")
        parser.add_argument('--ensure', action='store_true',
                            help="Build only if the project has no ready image of that name; one whose build failed is "
                                 "deleted and built again")
        parser.add_argument('--dir', type=Path, default=images.IMAGE_DIR, help="The image directory")

    def handle(self, *args, **options):
        directory, what = options['dir'], options['image']
        if not what:
            for name in images.available(directory):
                using = [image.name for image in conf.images().values() if image.build == name]
                self.stdout.write(f"{name}  {images.name(name, directory)}" + (
                    f"  (image {', '.join(using)})" if using else ''))
            return
        try:
            name = options['name'] or images.name(what, directory)
            provider_name = options['provider'] or conf.default_provider()
            if not provider_name:
                raise CommandError("SANDBOX_PROVIDERS names no provider: say --provider")
            provider = registry.provider(provider_name)
            if not hasattr(provider, 'build_image'):
                raise CommandError(f"The {provider_name} provider builds no images")
            outcome = asyncio.run(self._run(provider, what, directory, name, options['ensure']))
        except images.NotAnImage as exc:
            raise CommandError(str(exc))
        except ProviderError as exc:
            raise CommandError(exc.message)
        self.stdout.write(self.style.SUCCESS(outcome))

    async def _run(self, provider, what: str, directory: Path, name: str, ensure: bool) -> str:
        try:
            if ensure:
                status = await provider.image_status(name)
                if status not in (None, 'ready', *FAILED):
                    # Another build of it is under way, from a deploy or a person: wait for that one.
                    self.stdout.write(f"{name} is {status} at {provider.name}; waiting for it")
                    status = await provider.image_status(name, wait=True)
                if status == 'ready':
                    return f"{name} is already at {provider.name}"
                if status in FAILED:
                    self.stdout.write(f"{name} is at {provider.name} as {status}, from a build that failed: "
                                      "deleting it to build it again")
                    await self._delete(provider, name)
                elif status is not None:
                    raise CommandError(f"{name} is at {provider.name} as {status}")
            tries = len(BUILD_RETRY_WAITS) + 1
            for attempt in range(1, tries + 1):
                try:
                    image_id = await self._build(provider, what, directory, name)
                    return f"{name} is ready ({image_id})"
                except ProviderError as exc:
                    if attempt == tries:
                        raise ProviderError(exc.code, f"{exc.message} (after {tries} tries)",
                                            retryable=exc.retryable) from exc
                    # What the failed build left decides: a failed image is deleted and built again, no image
                    # is built again, and anything else (a build still under way) is not ours to replace.
                    status = await provider.image_status(name)
                    if status == 'ready':
                        return f"{name} is ready"
                    if status in FAILED:
                        await self._delete(provider, name)
                    elif status is not None:
                        raise
                    wait = BUILD_RETRY_WAITS[attempt - 1]
                    self.stdout.write(f"The build failed: {exc.message}. Trying again in {wait} s "
                                      f"(try {attempt + 1} of {tries})")
                    await _sleep(wait)
        finally:
            await provider.close()

    async def _build(self, provider, what: str, directory: Path, name: str) -> str:
        with tempfile.TemporaryDirectory(prefix='gc-sandbox-image-') as context:
            dockerfile = images.prepare(what, Path(context), directory)
            self.stdout.write(f"Building {name} at {provider.name} from {directory / what}")
            return await provider.build_image(context, dockerfile, name, on_log=self._log)

    async def _delete(self, provider, name: str) -> None:
        if not hasattr(provider, 'delete_image'):
            raise CommandError(f"{name} is at {provider.name} from a build that failed, and the {provider.name} "
                               "provider deletes no images: delete it there to build it again")
        await provider.delete_image(name)

    def _log(self, text: str) -> None:
        self.stdout.write(text, ending='')
        self.stdout.flush()
