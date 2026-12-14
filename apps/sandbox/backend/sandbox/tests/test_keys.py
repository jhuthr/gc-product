from datetime import datetime, timezone

from django.test import SimpleTestCase

from sandbox import keys

SANDBOX = 'gc://8dgz5jc2fy/dy4es0hc560f'
OWNER = 'gc://8dgz5jc2fy/k3j4h5g6f7d8'


class KeyTests(SimpleTestCase):
    def test_a_key_names_its_sandbox_and_back(self):
        key = keys.key_of(SANDBOX)

        self.assertEqual(key, 'gc-8dgz5jc2fy-dy4es0hc560f')
        self.assertEqual(keys.sandbox_of(key), SANDBOX)

    def test_what_is_not_a_key_names_no_sandbox(self):
        for wrong in ('', 'gc-probe', 'gc-8dgz5jc2fy-dy4es0hc560', 'gc-8dgz5jc2fy-dy4es0hc560f-20270104120000', None):
            with self.subTest(wrong=wrong):
                self.assertIsNone(keys.sandbox_of(wrong))

    def test_only_an_entity_id_has_a_key(self):
        with self.assertRaises(ValueError):
            keys.key_of('dy4es0hc560f')

    def test_a_snapshots_name_carries_its_key(self):
        key = keys.key_of(SANDBOX)
        name = keys.snapshot_name(key, datetime(2027, 1, 4, 12, 0, 5, tzinfo=timezone.utc))

        self.assertEqual(name, 'gc-8dgz5jc2fy-dy4es0hc560f-20270104120005')
        self.assertEqual(keys.key_of_snapshot(name), key)
        self.assertIsNone(keys.key_of_snapshot('someone-elses-snapshot'))

    def test_a_secrets_provider_name_carries_its_owner_and_is_a_valid_variable_name(self):
        stored = keys.provider_secret(OWNER, 'CLAUDE_CODE_OAUTH_TOKEN')

        self.assertEqual(stored, 'gcs_8dgz5jc2fy_k3j4h5g6f7d8__CLAUDE_CODE_OAUTH_TOKEN')
        self.assertRegex(stored, r'^[A-Za-z_][A-Za-z0-9_]*$')
        self.assertTrue(stored.startswith(keys.secret_prefix(OWNER)))
        self.assertEqual(keys.owner_and_name(stored), (OWNER, 'CLAUDE_CODE_OAUTH_TOKEN'))

    def test_a_name_with_underscores_of_its_own_is_read_back_whole(self):
        self.assertEqual(keys.owner_and_name(keys.provider_secret(OWNER, '__A__B')), (OWNER, '__A__B'))

    def test_a_secret_that_is_not_ours_has_no_owner(self):
        for wrong in ('GH_TOKEN', 'gcs_short_k3j4h5g6f7d8__X', 'gc_8dgz5jc2fy_claim'):
            with self.subTest(wrong=wrong):
                self.assertIsNone(keys.owner_and_name(wrong))

    def test_a_windows_host_label_is_a_dns_label_and_reads_back(self):
        for window, port, label in (
            ('terminal', None, 'terminal-dy4es0hc560f'), ('browser', None, 'browser-dy4es0hc560f'),
            ('agents', None, 'agents-dy4es0hc560f'), ('editor', None, 'editor-dy4es0hc560f'),
            ('preview', 3000, 'p3000-dy4es0hc560f'),
            ('mcp', None, 'mcp-dy4es0hc560f'),
        ):
            with self.subTest(window=window):
                made = keys.host_label(SANDBOX, window if port is None else '', port)
                self.assertEqual(made, label)
                self.assertRegex(made, r'^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$')
                self.assertNotEqual(made[2:4], '--')
                self.assertEqual(keys.parse_host_label(made), (window, port, 'dy4es0hc560f'))

    def test_a_host_label_that_names_no_window_is_refused(self):
        for wrong in ('', 'shell-dy4es0hc560f', 'p0-dy4es0hc560f', 'p70000-dy4es0hc560f', 'terminal-short',
                      '3000--dy4es0hc560f'):
            with self.subTest(wrong=wrong):
                self.assertIsNone(keys.parse_host_label(wrong))
        with self.assertRaises(ValueError):
            keys.host_label(SANDBOX, 'shell')
