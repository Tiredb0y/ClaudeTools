"""Windows uninstall regressions for long dependency paths and junction safety."""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
import json
from installation import remove_managed
from uninstall_data import clean_profile, remove_staging


def extended(path):
    value = str(path.absolute())
    return '\\\\?\\' + value if os.name == 'nt' else value


@unittest.skipUnless(os.name == 'nt', 'Windows path and reparse regressions')
class UninstallLongPaths(unittest.TestCase):
    def exercise(self, managed):
        root = Path(tempfile.mkdtemp(prefix='pi-uninstall-long-'))
        try:
            agent = root / 'agent'
            agent.mkdir()
            outside = root / 'outside'
            outside.mkdir()
            sentinel = outside / 'keep.txt'
            sentinel.write_text('KEEP')
            install = agent / ('install' if managed else 'node_modules')
            install.mkdir()
            if managed:
                (install / 'managed-install.json').write_text(json.dumps({'kind': 'pi-managed-install', 'schemaVersion': 1, 'layout': 'releases-v1'}))
            deep = install / ('x' * 85) / ('y' * 85) / ('z' * 85)
            Path(extended(deep)).mkdir(parents=True)
            Path(extended(deep / 'dependency.txt')).write_text('DISPOSABLE')
            result = subprocess.run(['cmd.exe', '/d', '/c', 'mklink', '/J', str(install / 'outside-link'), str(outside)], capture_output=True)
            self.assertEqual(result.returncode, 0)
            (agent / 'auth.json').write_text('{"fixture":true}')
            sessions = agent / 'sessions'
            sessions.mkdir()
            (sessions / 'history.jsonl').write_text('PRESERVE HISTORY')
            if managed:
                remove_managed(agent, sessions)
            else:
                clean_profile(agent, sessions)
            self.assertFalse(install.exists())
            self.assertEqual(sentinel.read_text(), 'KEEP')
            self.assertEqual((sessions / 'history.jsonl').read_text(), 'PRESERVE HISTORY')
            self.assertTrue((agent / 'auth.json').is_file())
            self.assertEqual(list(agent.glob('.pi-uninstall-*')), [])
        finally:
            remove_staging(root)

    def test_managed_long_paths_and_junction_target(self):
        self.exercise(True)

    def test_profile_long_paths_and_junction_target(self):
        self.exercise(False)

    def test_staging_root_junction_rejected(self):
        root = Path(tempfile.mkdtemp(prefix='pi-uninstall-root-link-'))
        try:
            outside = root / 'outside'
            outside.mkdir()
            sentinel = outside / 'keep.txt'
            sentinel.write_text('KEEP')
            link = root / 'link'
            subprocess.run(['cmd.exe', '/d', '/c', 'mklink', '/J', str(link), str(outside)], check=True, capture_output=True)
            with self.assertRaises(ValueError):
                remove_staging(link)
            self.assertEqual(sentinel.read_text(), 'KEEP')
            os.rmdir(link)
        finally:
            remove_staging(root)
