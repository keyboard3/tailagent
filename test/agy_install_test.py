"""Exercise registration in an isolated fake home only."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "installer", Path(__file__).resolve().parents[1] / "scripts/install-agy-sidecar.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class InstallTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(scratch.cleanup)
        self.addCleanup(os.umask, os.umask(0o077))
        home = Path(scratch.name)
        config = home / 'config'
        config.mkdir()
        self.path = config / 'config.json'
        self.original = '{"plugins":{"other":{}}}'
        self.path.write_text(self.original)
        self.target = config / 'sidecars' / installer.NAME
        stub = home / 'antigravity/bin/agentapi'
        stub.parent.mkdir(parents=True)
        stub.touch()
        for mock in (patch.object(installer, 'CONFIG', config), patch.object(installer.sys, 'platform', 'darwin')):
            mock.start()
            self.addCleanup(mock.stop)

    def test_install_preserves_existing_config_and_refuses_overwrite(self):
        installer.install()
        current = json.loads(self.path.read_bytes())
        self.assertEqual(current['plugins'], {'other': {}})
        self.assertEqual(current['sidecars'], {installer.NAME: {'enabled': True}})
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o700)
        self.assertNotIn('agent_permissions', json.loads((self.target / 'sidecar.json').read_bytes()))
        with self.assertRaises(SystemExit):
            installer.install()

    def test_registration_failure_can_be_retried(self):
        with patch.object(Path, 'replace', side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                installer.install()
        self.assertFalse(self.target.exists())
        self.assertEqual(self.path.read_text(), self.original)
        installer.install()
        self.assertTrue(self.target.is_dir())


if __name__ == '__main__':
    unittest.main()
