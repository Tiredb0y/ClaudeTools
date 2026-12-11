import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QSettings, Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from core import Config
from installation import (PACKAGE, INSTALL_WRAPPER, Cancelled, Installation,
    Maintenance, MaintenanceLock, discover, parse_release, powershell,
    remove_managed, version_key)
from installer_ui import InstallationDialog
from window import MainWindow


def managed_fixture(agent, version="1.2.3"):
    install = agent / "install"
    package = install / "releases" / version / "node_modules" / PACKAGE
    (package / "dist").mkdir(parents=True)
    (package / "package.json").write_text(json.dumps({"name": PACKAGE, "version": version}), encoding="utf-8")
    (package / "dist/cli.js").write_text("// fixture", encoding="utf-8")
    (install / "current-version").write_text(version, encoding="utf-8")
    (install / "managed-install.json").write_text(json.dumps({"kind": "pi-managed-install", "schemaVersion": 1, "layout": "releases-v1"}), encoding="utf-8")
    (agent / "bin").mkdir(exist_ok=True)
    for name in ["pi", "pi.cmd", "pi.ps1", "pi-launcher.js"]:
        (agent / "bin" / name).write_text("fixture", encoding="utf-8")
    return package


class InstallationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="PiChats-maintenance O'Brien ")
        self.root = Path(self.temp.name).resolve()
        self.agent = self.root / "agent"
        self.agent.mkdir()
        self.environ = patch.dict(os.environ, {"APPDATA": str(self.root / "appdata"), "LOCALAPPDATA": str(self.root / "localapp")})
        self.environ.start()
        self.which = patch("installation.shutil.which", return_value=None)
        self.which.start()

    def tearDown(self):
        self.which.stop()
        self.environ.stop()
        self.temp.cleanup()

    def service(self):
        return Maintenance(self.agent, self.agent / "sessions", sys.executable)

    def test_detect_managed_is_local_and_reads_version(self):
        managed_fixture(self.agent)
        with patch("urllib.request.build_opener", side_effect=AssertionError("Must not use network")), patch("subprocess.Popen", side_effect=AssertionError("Must not run commands")):
            info = discover(self.agent, sys.executable)
        self.assertTrue(info.ready)
        self.assertEqual(info.version, "1.2.3")
        self.assertEqual(info.kind, "managed")

    def test_install_existing_never_downloads_or_runs_installer(self):
        managed_fixture(self.agent)
        service = self.service()
        with patch.object(service, "download", side_effect=AssertionError("Duplicate download")), patch.object(service, "run_process", side_effect=AssertionError("Duplicate install")):
            result = service.execute("install")
        self.assertEqual(result["status"], "already_installed")
        self.assertFalse(result["downloaded"])

    def test_fresh_install_uses_official_download_and_verifies_result(self):
        service = self.service()
        calls = []
        def fake_installer(command, environment):
            self.assertIn("-NonInteractive", command)
            self.assertIn("-File", command)
            self.assertIn("-SourcePath", command)
            self.assertEqual(environment["PI_LEGACY_INSTALL"], "0")
            official = Path(command[-1])
            self.assertEqual(official.read_bytes(), b"official installer fixture")
            calls.append(command)
            managed_fixture(self.agent)
        with patch.object(service, "download", return_value=b"official installer fixture") as download, patch.object(service, "run_process", side_effect=fake_installer):
            result = service.execute("install")
        self.assertEqual(result["status"], "installed")
        self.assertEqual(download.call_args.args[0], "https://pi.dev/install.ps1")
        self.assertEqual(len(calls), 1)
        self.assertFalse(Path(calls[0][-1]).exists(), "Temporary installer should be removed")

    def test_failed_installer_does_not_report_success(self):
        service = self.service()
        with patch.object(service, "download", return_value=b"fixture"), patch.object(service, "run_process", side_effect=RuntimeError("failed download")):
            with self.assertRaises(RuntimeError):
                service.execute("install")
        self.assertFalse(discover(self.agent, sys.executable).installed)

    def test_managed_install_on_path_is_reused_for_custom_profile(self):
        managed_fixture(self.agent)
        with patch("installation.shutil.which", return_value=str(self.agent / "bin/pi.cmd")):
            info = discover(self.root / "other-profile", sys.executable)
        self.assertTrue(info.installed)
        self.assertEqual(Path(info.prefix), self.agent)

    def test_detect_missing_incomplete_and_npm(self):
        self.assertFalse(discover(self.agent, sys.executable).installed)
        package = managed_fixture(self.agent)
        (package / "dist/cli.js").unlink()
        self.assertEqual(discover(self.agent, sys.executable).kind, "incomplete")
        prefix = self.root / "npm"
        npm_package = prefix / "node_modules" / PACKAGE
        (npm_package / "dist").mkdir(parents=True)
        (npm_package / "package.json").write_text(json.dumps({"name": PACKAGE, "version": "2.0.0"}), encoding="utf-8")
        (npm_package / "dist/cli.js").write_text("// npm", encoding="utf-8")
        with patch("installation.shutil.which", return_value=str(prefix / "pi.cmd")):
            npm_info = discover(self.agent, sys.executable)
        self.assertEqual(npm_info.kind, "npm")
        self.assertEqual(npm_info.version, "2.0.0")

    def test_release_validation_and_semantic_version_order(self):
        raw = json.dumps({"schemaVersion": 1, "version": "1.10.0", "packages": [{"name": PACKAGE, "version": "1.10.0"}]})
        self.assertEqual(parse_release(raw), "1.10.0")
        self.assertGreater(version_key("1.10.0"), version_key("1.9.9"))
        self.assertGreater(version_key("1.0.0"), version_key("1.0.0-rc.10"))
        self.assertGreater(version_key("1.0.0-rc.10"), version_key("1.0.0-rc.2"))
        for value in ["[]", "{}", '{"schemaVersion":1,"version":"../../evil"}', '{"schemaVersion":1,"version":"1.0.0","packages":[]}']:
            with self.assertRaises(ValueError):
                parse_release(value)

    def test_check_fetches_only_release_metadata(self):
        managed_fixture(self.agent)
        service = self.service()
        raw = json.dumps({"schemaVersion": 1, "version": "1.2.4", "packages": [{"name": PACKAGE, "version": "1.2.4"}]}).encode()
        with patch.object(service, "download", return_value=raw) as download, patch.object(service, "run_process", side_effect=AssertionError("Must not update")):
            result = service.execute("check")
        self.assertEqual(result["status"], "available")
        self.assertEqual(download.call_count, 1)
        self.assertIn("/api/installer/releases/latest", download.call_args.args[0])

    def test_update_uses_real_cli_arguments_and_never_shell_text(self):
        managed_fixture(self.agent)
        service = self.service()
        with patch.object(service, "run_process") as run:
            result = service.execute("update", "--models")
        command, environment = run.call_args.args
        self.assertEqual(command[:2], [str(Path(sys.executable).resolve()), str(self.agent / "bin/pi-launcher.js")])
        self.assertEqual(command[2:], ["--agent-dir", str(self.agent), "update", "--models"])
        self.assertEqual(environment["PI_CODING_AGENT_DIR"], str(self.agent))
        self.assertEqual(result["status"], "updated")
        with self.assertRaises(ValueError):
            service.execute("update", "--force;bad-command")

    def test_direct_network_environment_is_scoped(self):
        service = self.service()
        service.direct = True
        info = Installation(node=sys.executable)
        with patch.dict(os.environ, {"HTTPS_PROXY": "http://127.0.0.1:1234", "HTTP_PROXY": "http://127.0.0.1:1234"}):
            env = service.environment(info)
            self.assertNotIn("HTTPS_PROXY", env)
            self.assertEqual(env["NO_PROXY"], "*")
            self.assertIn("HTTPS_PROXY", os.environ)

    def test_full_uninstall_keeps_only_history_and_api_material(self):
        managed_fixture(self.agent)
        saved = {}
        for name in ["auth.json", "models.json", "sessions/history.jsonl", ".sessions-pi-chats-trash/old-session.jsonl"]:
            path = self.agent / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes((name + " private fixture").encode())
            saved[path] = path.read_bytes()
        removed = ["settings.json", "models-store.json", "network/config.json", "extensions/my-extension.ts", "skills/example/SKILL.md", "cache/model-cache.json", "backups/settings.json", "bin/rg.exe", "bin/fd.exe", "win-git-bash/bin/bash.exe"]
        for name in removed:
            path = self.agent / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("{}", encoding="utf-8")
        shared = self.root / "shared-node.exe"
        shared.write_bytes(b"not owned by pi")
        service = self.service()
        with patch.object(service, "other_pi_processes", return_value=[]), patch.object(service, "download", side_effect=AssertionError("Uninstall must be offline")):
            result = service.execute("uninstall")
        self.assertEqual(result["status"], "uninstalled")
        self.assertFalse((self.agent / "install").exists())
        self.assertFalse((self.agent / "bin").exists())
        for name in removed:
            self.assertFalse((self.agent / name).exists(), name)
        for path, before in saved.items():
            self.assertEqual(path.read_bytes(), before)
        self.assertEqual(shared.read_bytes(), b"not owned by pi")
        self.assertEqual({p.name for p in self.agent.iterdir()}, {"auth.json", "models.json", "sessions", ".sessions-pi-chats-trash"})

    def test_api_keys_embedded_in_removed_settings_are_preserved(self):
        from uninstall_data import KEY_BACKUP
        managed_fixture(self.agent)
        settings = self.agent / "settings.json"
        settings.write_text(json.dumps({"theme": "dark", "custom": {"apiKey": "fixture-key", "color": "blue"}}), encoding="utf-8")
        (self.agent / "network").mkdir()
        (self.agent / "network/routes.json").write_text(json.dumps({"proxy": {"password": "fixture-pass", "port": 9}}), encoding="utf-8")
        service = self.service()
        with patch.object(service, "other_pi_processes", return_value=[]):
            result = service.execute("uninstall")
        self.assertFalse(settings.exists())
        self.assertFalse((self.agent / "network").exists())
        backup = json.loads((self.agent / KEY_BACKUP).read_text(encoding="utf-8"))
        by_source = {item["source"].replace("\\", "/"): item["values"] for item in backup["saved"]}
        self.assertEqual(by_source["settings.json"], {"custom": {"apiKey": "fixture-key"}})
        self.assertEqual(by_source["network/routes.json"], {"proxy": {"password": "fixture-pass"}})
        self.assertTrue(result["apiBackup"])
        # A second uninstall must not overwrite previously preserved keys.
        managed_fixture(self.agent)
        settings.write_text(json.dumps({"access_token": "second-key"}), encoding="utf-8")
        with patch.object(service, "other_pi_processes", return_value=[]):
            service.execute("uninstall")
        text = (self.agent / KEY_BACKUP).read_text(encoding="utf-8")
        self.assertIn("fixture-key", text)
        self.assertIn("second-key", text)
        self.assertNotIn("dark", text)

    def test_backup_conversations_and_old_api_keys_survive_cleanup(self):
        from uninstall_data import KEY_BACKUP
        managed_fixture(self.agent)
        backup_dir = self.agent / "backups"
        backup_dir.mkdir()
        conversation = backup_dir / "old-conversation.jsonl"
        conversation.write_bytes(b"conversation backup, preserved exactly")
        settings = backup_dir / "old-settings.json"
        settings.write_text(json.dumps({"api_key": "old-fixture-key", "theme": "old-theme"}), encoding="utf-8")
        service = self.service()
        with patch.object(service, "other_pi_processes", return_value=[]):
            service.execute("uninstall")
        self.assertEqual(conversation.read_bytes(), b"conversation backup, preserved exactly")
        self.assertFalse(settings.exists())
        content = (self.agent / KEY_BACKUP).read_text(encoding="utf-8")
        self.assertIn("old-fixture-key", content)
        self.assertNotIn("old-theme", content)

    def test_profile_cleanup_refuses_shared_user_directories(self):
        from uninstall_data import cleanup_targets
        for directory in (Path.home(), Path.home() / "Desktop", Path.home() / "Documents", Path(Path.home().anchor)):
            with self.assertRaises(ValueError):
                cleanup_targets(directory, directory / "sessions")

    def test_custom_nested_history_is_preserved_during_resource_reset(self):
        managed_fixture(self.agent)
        session = self.agent / "extensions/private/history"
        session.mkdir(parents=True)
        file = session / "conversation.jsonl"
        file.write_bytes(b"exact conversation data")
        extension = self.agent / "extensions/private/plugin.ts"
        extension.write_text("delete this extension", encoding="utf-8")
        service = Maintenance(self.agent, session, sys.executable)
        with patch.object(service, "other_pi_processes", return_value=[]):
            service.execute("uninstall")
        self.assertEqual(file.read_bytes(), b"exact conversation data")
        self.assertFalse(extension.exists())

    def test_failed_cleanup_preparation_rolls_back_installation(self):
        managed_fixture(self.agent)
        settings = self.agent / "settings.json"
        settings.write_text('{"theme":"light"}', encoding="utf-8")
        rename = Path.rename
        def reject_settings(source, target):
            if source == settings:
                raise PermissionError("fixture: file is locked")
            return rename(source, target)
        with patch.object(Path, "rename", reject_settings):
            with self.assertRaises(PermissionError):
                remove_managed(self.agent, self.agent / "sessions")
        self.assertTrue(discover(self.agent, sys.executable).ready)
        self.assertTrue(settings.is_file())
        self.assertFalse(list(self.agent.glob(".pi-uninstall-*")))

    def test_unknown_user_files_and_external_credentials_are_not_deleted(self):
        managed_fixture(self.agent)
        note = self.agent / "unrelated-work.txt"
        note.write_text("keep user work", encoding="utf-8")
        external = self.root / "external-key.txt"
        external.write_text("private fixture", encoding="utf-8")
        service = self.service()
        with patch.object(service, "other_pi_processes", return_value=[]):
            service.execute("uninstall")
        self.assertEqual(note.read_text(), "keep user work")
        self.assertEqual(external.read_text(), "private fixture")

    def test_uninstall_blocked_for_other_running_pi_and_unsafe_storage(self):
        managed_fixture(self.agent)
        service = self.service()
        with patch.object(service, "other_pi_processes", return_value=[123]):
            with self.assertRaises(RuntimeError):
                service.execute("uninstall")
        self.assertTrue((self.agent / "install/current-version").is_file())
        with self.assertRaises(ValueError):
            remove_managed(self.agent, self.agent / "install/history")
        self.assertTrue((self.agent / "install/current-version").is_file())

    def test_uninstall_refuses_unowned_directory(self):
        (self.agent / "install").mkdir()
        marker = self.agent / "install/user-data.txt"
        marker.write_text("keep", encoding="utf-8")
        with self.assertRaises(ValueError):
            remove_managed(self.agent, self.agent / "sessions")
        self.assertEqual(marker.read_text(), "keep")

    def test_lock_prevents_parallel_mutation(self):
        with MaintenanceLock(self.agent):
            with self.assertRaises(RuntimeError):
                with MaintenanceLock(self.agent):
                    self.fail("Should not acquire the same lock twice")
        with MaintenanceLock(self.agent):
            pass

    def test_cancelled_job_has_no_effect(self):
        managed_fixture(self.agent)
        service = self.service()
        service.cancel()
        with self.assertRaises(Cancelled):
            service.execute("uninstall")
        self.assertTrue(discover(self.agent, sys.executable).installed)

    @unittest.skipUnless(os.name == "nt", "Windows installer")
    def test_official_bootstrap_default_choices_and_quoted_paths(self):
        required = ["Read-NodeNpmInstallChoice", "Read-GitBashInstallChoice", "Choose-PiAction", "Get-PiAgentDir", "Select-PiManagedInstallDir"]
        source = "\n".join("function " + name + " { throw 'Original interactive function must be overridden' }" for name in required)
        source += "\nfunction Invoke-PiInstaller { @{node=(Read-NodeNpmInstallChoice);git=(Read-GitBashInstallChoice);agent=(Get-PiAgentDir);root=(Select-PiManagedInstallDir)} | ConvertTo-Json -Compress }\nInvoke-PiInstaller\n"
        official = self.root / "official.ps1"
        wrapper = self.root / "wrapper.ps1"
        official.write_text(source, encoding="utf-8-sig")
        wrapper.write_text(INSTALL_WRAPPER, encoding="utf-8-sig")
        env = dict(os.environ, PI_CODING_AGENT_DIR=str(self.agent))
        result = subprocess.run([powershell(), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(wrapper), "-SourcePath", str(official)], capture_output=True, text=True, encoding="utf-8", errors="replace", env=env, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        value = json.loads(result.stdout.strip())
        self.assertTrue(value["node"])
        self.assertEqual(value["git"], "portable")
        self.assertEqual(value["agent"], str(self.agent))
        self.assertEqual(value["root"], str(self.agent / "install"))
        # An upstream structure change must fail before the entrypoint executes.
        official.write_text("Write-Output 'must-not-execute'", encoding="utf-8-sig")
        rejected = subprocess.run([powershell(), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(wrapper), "-SourcePath", str(official)], capture_output=True, text=True, timeout=15)
        self.assertNotEqual(rejected.returncode, 0)
        self.assertNotIn("must-not-execute", rejected.stdout)


class ManagerUiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])
        cls.settings = tempfile.TemporaryDirectory(prefix="PiChats-manager-prefs-")
        QSettings.setDefaultFormat(QSettings.Format.IniFormat)
        QSettings.setPath(QSettings.Format.IniFormat, QSettings.Scope.UserScope, cls.settings.name)

    @classmethod
    def tearDownClass(cls):
        cls.settings.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="PiChats-manager-")
        self.root = Path(self.temp.name).resolve()
        managed_fixture(self.root)
        self.owner = MainWindow(Config(self.root, self.root / "sessions", sys.executable, self.root / "bin/pi-launcher.js"), auto_scan=False)
        self.dialog = InstallationDialog(self.owner)
        self.dialog.show()

    def tearDown(self):
        if self.dialog.worker:
            self.dialog.worker.service.cancel()
            self.dialog.worker.wait(5000)
            self.app.processEvents()
        self.dialog.close()
        self.owner.busy = False
        self.owner.close()
        self.temp.cleanup()

    def test_installed_button_does_not_create_worker_or_disconnect(self):
        self.assertIn("1.2.3", self.dialog.version_label.text())
        with patch("installer_ui.MaintenanceThread", side_effect=AssertionError("No background operation needed")), patch.object(self.owner, "disconnect_pi", side_effect=AssertionError("Must retain connection")):
            self.dialog.start_operation("install")
        self.assertIn("هیچ فایلی دانلود نشد", self.dialog.status.text())
        self.assertIsNone(self.dialog.worker)

    def test_manager_opens_on_machine_without_pi_or_node(self):
        self.owner.config = Config(self.root / "empty-agent", self.root / "history", "", self.root / "empty-agent/bin/pi-launcher.js")
        with patch("installation.shutil.which", return_value=None), patch.dict(os.environ, {"APPDATA": str(self.root / "empty-appdata"), "LOCALAPPDATA": str(self.root / "empty-local")}):
            self.dialog.refresh_status()
        self.assertFalse(self.dialog.info.installed)
        self.assertFalse(self.dialog.info.node)
        self.assertTrue(self.dialog.install_button.isEnabled())
        self.assertFalse(self.dialog.update_button.isEnabled())
        self.assertIn("نصب نیست", self.dialog.version_label.text())

    def test_full_uninstall_result_clears_pi_runtime_preferences(self):
        self.owner.preferences.setValue("autoRetry", False)
        self.owner.preferences.setValue("autoCompaction", False)
        self.owner.preferences.setValue("savedDrafts", {"session": "keep my draft"})
        self.dialog.result_data = {"success": True, "status": "uninstalled"}
        self.dialog.last_operation = "uninstall"
        self.dialog.operation_finished()
        self.assertFalse(self.owner.preferences.contains("autoRetry"))
        self.assertFalse(self.owner.preferences.contains("autoCompaction"))
        self.assertEqual(self.owner.preferences.value("savedDrafts"), {"session": "keep my draft"})
        self.assertIn("اطلاعات API حفظ شدند", self.dialog.status.text())

    def test_uninstall_requires_confirmation(self):
        from PySide6.QtWidgets import QMessageBox
        with patch("installer_ui.QMessageBox.exec", return_value=QMessageBox.StandardButton.No), patch.object(self.dialog, "start_operation") as start:
            self.dialog.confirm_uninstall()
        start.assert_not_called()
        self.assertTrue(discover(self.root, sys.executable).installed)

    def test_background_check_keeps_ui_responsive(self):
        def slow_check(service, operation, scope):
            time.sleep(.12)
            return {"status": "available", "version": "1.2.3", "latest": "1.2.4"}
        with patch("installer_ui.Maintenance.execute", slow_check):
            self.dialog.start_operation("check")
            self.assertIsNotNone(self.dialog.worker)
            self.dialog.reject()
            self.assertIsNotNone(self.dialog.worker)
            deadline = time.monotonic() + 5
            while self.dialog.worker and time.monotonic() < deadline:
                self.app.processEvents()
                QTest.qWait(10)
        self.assertIsNone(self.dialog.worker)
        self.assertIn("1.2.4", self.dialog.status.text())
        self.assertTrue(self.dialog.install_button.isEnabled())


if __name__ == "__main__":
    unittest.main()
