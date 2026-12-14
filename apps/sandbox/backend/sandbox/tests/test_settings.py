from django.test import SimpleTestCase, override_settings

from sandbox import conf

PROVIDERS = {'fake': {}}
IMAGE = {'image': 'gc-sandbox-standard:test'}
SIZE = {'vcpu': 4, 'memory_gib': 4, 'disk_gib': 20}
GOOD = dict(SANDBOX_PROVIDERS=PROVIDERS, SANDBOX_IMAGES={'standard': IMAGE}, SANDBOX_SIZES={'standard': SIZE},
            SANDBOX_PREVIEW_DOMAIN='sbx.localhost:8144', SANDBOX_MAX_KEEP_SAVED_FOR_DAYS=30)


def errors(**settings) -> list[str]:
    with override_settings(**{**GOOD, **settings}):
        return [error.id for error in conf.check_settings()]


class SettingsTests(SimpleTestCase):
    def test_complete_settings_load(self):
        self.assertEqual(errors(), [])

    def test_an_app_with_nothing_configured_loads(self):
        with override_settings(SANDBOX_PROVIDERS=None, SANDBOX_IMAGES=None, SANDBOX_SIZES=None,
                               SANDBOX_PREVIEW_DOMAIN=''):
            self.assertEqual(conf.check_settings(), [])
            self.assertEqual((conf.images(), conf.sizes(), conf.default_image(), conf.default_size()),
                             ({}, {}, None, None))

    def test_a_provider_the_app_does_not_ship_refuses_to_load(self):
        self.assertEqual(errors(SANDBOX_PROVIDERS={'fake': {}, 'e2b': {}}), ['sandbox.E001'])

    def test_images_and_sizes_with_no_provider_refuse_to_load(self):
        self.assertEqual(errors(SANDBOX_PROVIDERS={}), ['sandbox.E001'])

    def test_images_and_sizes_are_set_together(self):
        self.assertEqual(errors(SANDBOX_SIZES={}), ['sandbox.E002'])
        self.assertEqual(errors(SANDBOX_IMAGES={}), ['sandbox.E002'])

    def test_an_image_without_a_name_at_the_provider_or_a_build_refuses_to_load(self):
        self.assertEqual(errors(SANDBOX_IMAGES={'standard': {}}), ['sandbox.E002'])

    def test_an_image_names_its_image_or_the_apps_image_it_builds_but_not_both(self):
        self.assertEqual(errors(SANDBOX_IMAGES={'standard': {'build': 'standard'}}), [])
        self.assertEqual(errors(SANDBOX_IMAGES={'standard': {**IMAGE, 'build': 'standard'}}), ['sandbox.E002'])

    def test_an_image_that_builds_an_image_the_app_does_not_have_refuses_to_load(self):
        self.assertEqual(errors(SANDBOX_IMAGES={'standard': {'build': 'gpu'}}), ['sandbox.E002'])

    def test_an_image_that_builds_the_apps_image_runs_it_under_its_content_name(self):
        from sandbox import images

        with override_settings(**{**GOOD, 'SANDBOX_IMAGES': {'standard': {'build': 'standard'}}}):
            image = conf.images()['standard']
        self.assertEqual((image.image, image.build), (images.name('standard'), 'standard'))

    def test_a_size_that_is_not_a_whole_number_refuses_to_load(self):
        for field, wrong in (('vcpu', 0), ('memory_gib', '4'), ('disk_gib', 2.5), ('vcpu', True), ('disk_gib', None)):
            with self.subTest(field=field, wrong=wrong):
                self.assertEqual(errors(SANDBOX_SIZES={'standard': {**SIZE, field: wrong}}), ['sandbox.E002'])

    def test_a_size_with_an_odd_number_of_vcpus_refuses_to_load(self):
        # Providers count cores of two vCPUs each.
        self.assertEqual(errors(SANDBOX_SIZES={'standard': {**SIZE, 'vcpu': 3}}), ['sandbox.E002'])

    def test_a_name_that_cannot_be_an_address_refuses_to_load(self):
        self.assertEqual(errors(SANDBOX_IMAGES={'My Image': IMAGE}), ['sandbox.E002'])
        self.assertEqual(errors(SANDBOX_SIZES={'Big One': SIZE}), ['sandbox.E002'])

    def test_the_longest_a_saved_sandbox_is_kept_has_bounds(self):
        for wrong in (0, 13, 366, '30', None, True):
            with self.subTest(wrong=wrong):
                self.assertEqual(errors(SANDBOX_MAX_KEEP_SAVED_FOR_DAYS=wrong), ['sandbox.E003'])
        self.assertEqual(errors(SANDBOX_MAX_KEEP_SAVED_FOR_DAYS=14), [])

    def test_the_longest_hold_has_bounds(self):
        for wrong in (0, -1, 86401, '1800', None, True, 1.5):
            with self.subTest(wrong=wrong):
                self.assertEqual(errors(SANDBOX_HOLD_MAX_SECONDS=wrong), ['sandbox.E005'])
        for right in (1, 1800, 86400):
            self.assertEqual(errors(SANDBOX_HOLD_MAX_SECONDS=right), [])

    def test_the_longest_hold_is_shown_in_minutes_and_short_ones_in_seconds(self):
        for seconds, text in ((1800, '30 minutes'), (60, '1 minute'), (120, '2 minutes'), (2730, '45 minutes'),
                              (5, '5 seconds'), (90, '90 seconds'), (1, '1 second')):
            with self.subTest(seconds=seconds):
                self.assertEqual(conf.span_text(seconds), text)

    def test_images_without_a_preview_domain_refuse_to_load(self):
        for wrong in ('', None, 'https://sbx.example.dev', 'sbx example', '*.sbx.example.dev'):
            with self.subTest(wrong=wrong):
                self.assertEqual(errors(SANDBOX_PREVIEW_DOMAIN=wrong), ['sandbox.E004'])

    def test_images_and_sizes_keep_the_order_of_the_settings_and_the_first_is_the_default(self):
        with override_settings(SANDBOX_PROVIDERS=PROVIDERS, SANDBOX_IMAGES={'gpu': IMAGE, 'standard': IMAGE},
                               SANDBOX_SIZES={'large': {**SIZE, 'memory_gib': 8}, 'standard': SIZE}):
            self.assertEqual((list(conf.images()), list(conf.sizes())), (['gpu', 'standard'], ['large', 'standard']))
            self.assertEqual((conf.default_image(), conf.default_size(), conf.default_provider()),
                             ('gpu', 'large', 'fake'))
            self.assertEqual(conf.images()['gpu'], conf.Image('gpu', 'gc-sandbox-standard:test'))
            self.assertEqual(conf.sizes()['large'], conf.Size('large', 4, 8, 20))
            self.assertEqual(conf.sizes()['large'].line, '4 vCPU, 8 GB memory, 20 GB disk')

    def test_the_preview_scheme_is_http_only_on_localhost(self):
        for domain, scheme in (('sbx.localhost:8144', 'http'), ('localhost:8144', 'http'), ('sbx.example.dev', 'https')):
            with self.subTest(domain=domain), override_settings(SANDBOX_PREVIEW_DOMAIN=domain):
                self.assertEqual(conf.preview_scheme(), scheme)

    def test_a_provider_key_comes_from_settings(self):
        with override_settings(DAYTONA_API_KEY='k'):
            self.assertEqual(conf.provider_key('daytona'), 'k')


class DaytonaRegionSettingTests(SimpleTestCase):
    """`SANDBOX_DAYTONA_REGION` (default the group `us`) is where Daytona machines are made and found;
    `SANDBOX_DAYTONA_IMAGE_REGION` (default us-east-ash-1) is the concrete region the image is built in."""

    @staticmethod
    def daytona(**env) -> dict:
        import importlib.util
        import os
        from unittest.mock import patch

        import gc_product.settings as installed

        spec = importlib.util.spec_from_file_location('gc_product_settings_copy', installed.__file__)
        module = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, {'SANDBOX_PROVIDER': 'daytona', **env}):
            for name in ('SANDBOX_DAYTONA_REGION', 'SANDBOX_DAYTONA_IMAGE_REGION'):
                if name not in env:
                    os.environ.pop(name, None)
            spec.loader.exec_module(module)
        return module.SANDBOX_PROVIDERS['daytona']

    def test_the_defaults_are_the_group_us_for_machines_and_us_east_ash_1_for_the_image(self):
        self.assertEqual(self.daytona(), {'region': 'us', 'image_region': 'us-east-ash-1'})

    def test_a_blank_value_is_the_default(self):
        self.assertEqual(self.daytona(SANDBOX_DAYTONA_REGION='  ', SANDBOX_DAYTONA_IMAGE_REGION=''),
                         {'region': 'us', 'image_region': 'us-east-ash-1'})

    def test_the_environment_names_each_region(self):
        self.assertEqual(
            self.daytona(SANDBOX_DAYTONA_REGION=' eu ', SANDBOX_DAYTONA_IMAGE_REGION='us-east-iad-2'),
            {'region': 'eu', 'image_region': 'us-east-iad-2'})

    def test_the_provider_takes_both_from_its_settings(self):
        from sandbox.providers.daytona import DaytonaProvider

        provider = DaytonaProvider('key', self.daytona(SANDBOX_DAYTONA_IMAGE_REGION='us-east-iad-2'))
        self.assertEqual((provider.region, provider.image_region), ('us', 'us-east-iad-2'))


class HoldMaxSettingTests(SimpleTestCase):
    """`SANDBOX_HOLD_MAX_SECONDS` (default 1800) is the longest a held run keeps its sandbox on."""

    @staticmethod
    def hold_max(**env) -> int:
        import importlib.util
        import os
        from unittest.mock import patch

        import gc_product.settings as installed

        spec = importlib.util.spec_from_file_location('gc_product_settings_copy', installed.__file__)
        module = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, env):
            if 'SANDBOX_HOLD_MAX_SECONDS' not in env:
                os.environ.pop('SANDBOX_HOLD_MAX_SECONDS', None)
            spec.loader.exec_module(module)
        return module.SANDBOX_HOLD_MAX_SECONDS

    def test_the_default_is_thirty_minutes(self):
        self.assertEqual(self.hold_max(), 1800)
        self.assertEqual(self.hold_max(SANDBOX_HOLD_MAX_SECONDS=' '), 1800)

    def test_the_environment_sets_it(self):
        self.assertEqual(self.hold_max(SANDBOX_HOLD_MAX_SECONDS='600'), 600)
