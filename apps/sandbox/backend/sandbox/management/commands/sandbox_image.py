"""`manage.py sandbox_image`: build a machine image in a provider's project."""
import asyncio
import tempfile
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from sandbox import conf, images
from sandbox.providers import registry
from sandbox.providers.port import ProviderError


class Command(BaseCommand):
    help = (
        "Build one of the app's machine images (apps/sandbox/image) in a provider's project. Its name there is "
        "gc-sandbox-<image>-<hash of what it is built from>, the name an image in SANDBOX_IMAGES that builds it asks for, so a "
        "changed image gets a new name and an unchanged one is the image already there. With --ensure, an image "
        "the project already has is not built again."
    )

    def add_arguments(self, parser):
        parser.add_argument('image', nargs='?', help="The image to build: a directory of apps/sandbox/image")
        parser.add_argument('--name', help="The image's name at the provider. Default: named by its content")
        parser.add_argument('--provider', help="Default: the deployment's provider")
        parser.add_argument('--ensure', action='store_true',
                            help="Build only if the project has no ready image of that name")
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
                if status not in (None, 'ready', 'failed', 'error'):
                    # Another build of it is under way, from a deploy or a person: wait for that one.
                    self.stdout.write(f"{name} is {status} at {provider.name}; waiting for it")
                    status = await provider.image_status(name, wait=True)
                if status == 'ready':
                    return f"{name} is already at {provider.name}"
                if status is not None:
                    raise CommandError(
                        f"{name} is at {provider.name} as {status}: delete it there to build it again")
            with tempfile.TemporaryDirectory(prefix='gc-sandbox-image-') as context:
                dockerfile = images.prepare(what, Path(context), directory)
                self.stdout.write(f"Building {name} at {provider.name} from {directory / what}")
                image_id = await provider.build_image(context, dockerfile, name, on_log=self._log)
            return f"{name} is ready ({image_id})"
        finally:
            await provider.close()

    def _log(self, text: str) -> None:
        self.stdout.write(text, ending='')
        self.stdout.flush()
