import re
import tempfile
from pathlib import Path
from unittest import TestCase

from sandbox import images

BASE = """# syntax=docker/dockerfile:1
# The base image.
FROM debian:13-slim

ARG TARGETARCH
COPY gcd /opt/gc/src/gcd
ENTRYPOINT ["/usr/local/bin/gc-init"]
"""
TEMPLATE = """# syntax=docker/dockerfile:1
# A template.
ARG BASE=gc-sandbox-base:dev
ARG DEBIAN_VERSION=13

FROM ${BASE}

ARG NODE_MAJOR=26
RUN node --version
"""


class ImageTests(TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.write('base/Dockerfile', BASE)
        self.write('standard/Dockerfile', TEMPLATE)
        self.write('gcd/router.py', 'ROUTER = 1\n')
        self.write('gcd/__pycache__/router.cpython-313.pyc', 'x')
        self.write('README.md', 'Images.\n')

    def write(self, path: str, text: str) -> None:
        target = self.directory / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)

    def test_the_directories_with_a_dockerfile_are_the_images(self):
        self.assertEqual(images.available(self.directory), ['base', 'standard'])
        self.assertEqual(images.available(self.directory / 'nowhere'), [])

    def test_the_base_image_builds_from_its_own_dockerfile_without_the_frontend_line(self):
        self.assertEqual(images.dockerfile('base', self.directory), BASE.split('\n', 1)[1])

    def test_a_template_is_built_as_one_stage_the_base_images_instructions_before_its_own(self):
        text = images.dockerfile('standard', self.directory)

        self.assertEqual(text.splitlines(), [
            'ARG DEBIAN_VERSION=13',
            'FROM debian:13-slim',
            '',
            'ARG TARGETARCH',
            'COPY gcd /opt/gc/src/gcd',
            'ENTRYPOINT ["/usr/local/bin/gc-init"]',
            '',
            'ARG NODE_MAJOR=26',
            'RUN node --version',
        ])

    def test_a_base_image_of_several_stages_is_refused(self):
        self.write('base/Dockerfile', 'FROM golang:1 AS build\nRUN make\nFROM debian:13-slim\nCOPY --from=build /x /x\n')

        for what in ('base', 'standard'):
            with self.assertRaisesRegex(images.NotAnImage, 'base/Dockerfile has 2 stages .*one FROM'):
                images.dockerfile(what, self.directory)

    def test_a_template_with_a_stage_of_its_own_is_refused(self):
        self.write('standard/Dockerfile', 'FROM ghcr.io/astral-sh/uv:1 AS uv\nFROM ${BASE}\nCOPY --from=uv /uv /bin/\n')
        with self.assertRaisesRegex(images.NotAnImage, 'a stage before the one that builds on the base image'):
            images.dockerfile('standard', self.directory)

        self.write('standard/Dockerfile', 'FROM ${BASE}\nRUN true\nFROM scratch\n')
        with self.assertRaisesRegex(images.NotAnImage, r'more than one stage \(FROM scratch\)'):
            images.dockerfile('standard', self.directory)

    def test_a_template_that_copies_from_its_own_directory_is_refused(self):
        self.write('standard/Dockerfile', TEMPLATE + 'COPY tools /opt/tools\n')

        with self.assertRaisesRegex(images.NotAnImage, 'copies from its own directory'):
            images.dockerfile('standard', self.directory)

    def test_an_image_the_directory_does_not_have_is_named_with_those_it_has(self):
        with self.assertRaisesRegex(images.NotAnImage, "no image named 'gpu' .*base, standard"):
            images.dockerfile('gpu', self.directory)

    def test_the_context_is_the_image_directory_and_the_one_dockerfile(self):
        into = Path(self.enterContext(tempfile.TemporaryDirectory()))

        name = images.prepare('standard', into, self.directory)

        self.assertEqual(name, 'Dockerfile.gc')
        self.assertEqual((into / name).read_text(), images.dockerfile('standard', self.directory))
        self.assertEqual(sorted(str(path.relative_to(into)) for path in into.rglob('*') if path.is_file()), [
            'Dockerfile.gc', 'README.md', 'base/Dockerfile', 'gcd/router.py', 'standard/Dockerfile'])

    def test_the_apps_own_images_are_ones_a_provider_can_build(self):
        if not images.IMAGE_DIR.is_dir():
            self.skipTest('the image directory is not beside this package')

        self.assertEqual(images.available(), ['base', 'standard'])
        standard = images.dockerfile('standard')
        self.assertNotIn('${BASE}', standard)
        # A provider's builder has its own frontend: no directive, and nothing a newer frontend adds.
        for text in (standard, images.dockerfile('base')):
            self.assertNotRegex(text, r'(?m)^#\s*syntax\s*=')
            self.assertNotRegex(text, r'(?m)^\s*RUN\s+--|<<-?\s*[\'"]?EOF|^\s*COPY\s+--(link|chmod|parents)')
        self.assertEqual(standard.count('ENTRYPOINT ["/usr/local/bin/gc-init"]'), 1)
        self.assertEqual(len(re.findall(r'(?m)^FROM ', standard)), 1)
        self.assertLess(standard.index('ENTRYPOINT'), standard.index('NODE_MAJOR'))


class ImageNameTests(TestCase):
    """An image's name at a provider changes exactly when what it is built from does."""

    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.write('base/Dockerfile', BASE.replace('COPY gcd /opt/gc/src/gcd', 'COPY gcd /opt/gc/src/gcd\nCOPY base/gc-init \\\n    /usr/local/bin/'))
        self.write('standard/Dockerfile', TEMPLATE)
        self.write('gcd/router.py', 'ROUTER = 1\n')
        self.write('base/gc-init', '#!/bin/sh\n')
        self.write('README.md', 'Images.\n')
        images.name.cache_clear()
        self.addCleanup(images.name.cache_clear)

    def write(self, path: str, text: str) -> None:
        target = self.directory / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)

    def hashes(self) -> tuple[str, str]:
        return images.content_hash('base', self.directory), images.content_hash('standard', self.directory)

    def test_the_name_is_the_image_and_a_hash_of_what_it_is_built_from(self):
        name = images.name('standard', self.directory)

        self.assertRegex(name, r'^gc-sandbox-standard-[0-9a-f]{12}$')
        self.assertEqual(name, f"gc-sandbox-standard-{images.content_hash('standard', self.directory)[:12]}")

    def test_the_same_files_give_the_same_name(self):
        again = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for path in self.directory.rglob('*'):
            if path.is_file():
                (again / path.relative_to(self.directory)).parent.mkdir(parents=True, exist_ok=True)
                (again / path.relative_to(self.directory)).write_bytes(path.read_bytes())

        self.assertEqual(images.content_hash('standard', again), images.content_hash('standard', self.directory))

    def test_a_file_the_image_copies_in_changes_the_name_of_every_image_built_on_it(self):
        before = self.hashes()

        self.write('gcd/router.py', 'ROUTER = 2\n')

        after = self.hashes()
        self.assertNotEqual(after[0], before[0])
        self.assertNotEqual(after[1], before[1])

    def test_a_file_copied_on_a_continued_line_counts(self):
        before = self.hashes()

        self.write('base/gc-init', '#!/bin/sh\necho changed\n')

        self.assertNotEqual(self.hashes()[0], before[0])

    def test_making_a_copied_file_executable_changes_the_name(self):
        before = self.hashes()

        (self.directory / 'base/gc-init').chmod(0o755)

        self.assertNotEqual(self.hashes()[0], before[0])

    def test_a_template_s_own_instructions_change_only_its_name(self):
        before = self.hashes()

        self.write('standard/Dockerfile', TEMPLATE.replace('NODE_MAJOR=26', 'NODE_MAJOR=27'))

        after = self.hashes()
        self.assertEqual(after[0], before[0])
        self.assertNotEqual(after[1], before[1])

    def test_what_the_image_does_not_copy_in_leaves_the_name_alone(self):
        before = self.hashes()

        self.write('README.md', 'Images, documented better.\n')
        self.write('gcd/__pycache__/router.cpython-313.pyc', 'compiled')
        self.write('notes.txt', 'nothing copies this\n')

        self.assertEqual(self.hashes(), before)

    def test_a_dockerfile_that_copies_what_the_directory_does_not_have_is_refused(self):
        self.write('base/Dockerfile', BASE.replace('COPY gcd', 'COPY missing'))

        with self.assertRaisesRegex(images.NotAnImage, 'copies missing'):
            images.content_hash('base', self.directory)

    def test_the_apps_own_images_are_named(self):
        if not images.IMAGE_DIR.is_dir():
            self.skipTest('the image directory is not beside this package')

        for what in images.available():
            with self.subTest(what=what):
                self.assertRegex(images.name(what), rf'^gc-sandbox-{what}-[0-9a-f]{{12}}$')
