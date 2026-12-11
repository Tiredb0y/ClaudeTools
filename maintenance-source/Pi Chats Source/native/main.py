"""Native Windows pi client. Build with build.py; no browser or HTTP server."""
from __future__ import annotations

import argparse
import json
import os
import sys
import traceback
from pathlib import Path

from PySide6.QtCore import Qt, QSettings, QTimer
from PySide6.QtWidgets import QApplication, QMessageBox

from core import Config
from rpc import RpcClient
from window import MainWindow, app_icon, apply_theme


def verify_uninstall_fixture():
    """Exercise full cleanup inside a disposable folder, never the real profile."""
    import tempfile
    from installation import remove_managed
    from uninstall_data import KEY_BACKUP
    with tempfile.TemporaryDirectory(prefix="PiChats-packaged-uninstall-") as directory:
        agent = Path(directory) / "agent"
        (agent / "install").mkdir(parents=True)
        (agent / "install/managed-install.json").write_text(json.dumps({"kind": "pi-managed-install", "schemaVersion": 1, "layout": "releases-v1"}), encoding="utf-8")
        (agent / "sessions").mkdir()
        (agent / "sessions/test.jsonl").write_bytes(b"exact fixture conversation")
        (agent / "auth.json").write_bytes(b"exact fixture API credentials")
        (agent / "models.json").write_bytes(b"exact fixture model connection")
        (agent / "settings.json").write_text(json.dumps({"theme": "fixture-theme", "apiKey": "fixture-key"}), encoding="utf-8")
        (agent / "extensions").mkdir()
        (agent / "extensions/test.ts").write_text("fixture extension", encoding="utf-8")
        remove_managed(agent, agent / "sessions")
        removed = not any((agent / name).exists() for name in ("install", "settings.json", "extensions"))
        preserved = (agent / "sessions/test.jsonl").read_bytes() == b"exact fixture conversation" and (agent / "auth.json").read_bytes() == b"exact fixture API credentials" and (agent / "models.json").read_bytes() == b"exact fixture model connection"
        backup = json.loads((agent / KEY_BACKUP).read_text(encoding="utf-8"))
        preserved = preserved and backup["saved"][0]["values"] == {"apiKey": "fixture-key"}
        if not removed or not preserved:
            raise AssertionError("Full uninstall fixture did not preserve chat/API data or remove pi settings")
        return {"fullUninstallRemovesSettings": removed, "fullUninstallKeepsChatsAndApi": preserved}


def smoke_test(app, window, report_file):
    """Check the built GUI in an isolated profile without pi, Node or a network."""
    def check():
        report = {"success": False, "executable": bool(getattr(sys, "frozen", False))}
        manager = None
        try:
            from installer_ui import InstallationDialog
            manager = InstallationDialog(window)
            report.update({"nativeWindow": window.isVisible(),
                           "installationManager": window.install_button.isVisible(),
                           "piAbsent": not manager.info.installed,
                           "nodeAbsent": not manager.info.node})
            report.update(verify_uninstall_fixture())
            if not all(report.get(key) for key in ("nativeWindow", "installationManager", "piAbsent", "nodeAbsent", "fullUninstallRemovesSettings", "fullUninstallKeepsChatsAndApi")):
                raise AssertionError("The standalone GUI smoke test did not pass")
            report["success"] = True
        except Exception as error:
            report["error"] = str(error)
        finally:
            if manager is not None:
                manager.close()
            report_file.parent.mkdir(parents=True, exist_ok=True)
            report_file.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            window.close()
            app.exit(0 if report["success"] else 1)
    QTimer.singleShot(150, check)


def self_test(app, window, report_file):
    """Exercise the packaged UI and the real installed pi without a model call."""
    report = {"executable": bool(getattr(sys, "frozen", False)), "success": False}
    client = RpcClient(window)
    finished = False
    received = set()
    timeout = QTimer(window)
    timeout.setSingleShot(True)

    def finish(error=None):
        nonlocal finished
        if finished:
            return
        finished = True
        timeout.stop()
        if error:
            report["error"] = str(error)
        else:
            report["success"] = True
        client.close()
        report_file.parent.mkdir(parents=True, exist_ok=True)
        report_file.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        window.busy = False
        window.close()
        app.exit(0 if report["success"] else 1)

    def record(value):
        if value.get("type") == "extension_ui_request" and value.get("method") in ("confirm", "input", "editor", "select"):
            client.send_record({"type": "extension_ui_response", "id": value.get("id"), "cancelled": True})
        elif value.get("type") == "response":
            if not value.get("success"):
                finish(value.get("error"))
                return
            command = value.get("command")
            data = value.get("data") or {}
            received.add(command)
            if command == "get_state":
                report["piRpcConnected"] = True
                report["stateReply"] = True
                report["hasModel"] = bool(data.get("model"))
            elif command == "get_available_thinking_levels":
                report["supportedThinkingLevels"] = len(data.get("levels", []))
            elif command == "get_commands":
                report["commandDiscovery"] = True
            elif command == "get_session_stats":
                report["usageStatistics"] = True
            if {"get_state", "get_available_thinking_levels", "get_commands", "get_session_stats"}.issubset(received):
                QTimer.singleShot(100, finish)

    def begin():
        try:
            sessions, errors = window.index.scan(window.config.session_dir)
            window.index_ready(sessions, errors)
            report["sessions"] = len(sessions)
            report["unreadableFiles"] = errors
            window.messages = [{"role": "user", "text": "آزمایش رابط برنامه"}, {"role": "assistant", "text": "نمایش فارسی و English\nبدون ارسال پیام به مدل."}]
            window.render()
            report["nativeWindow"] = window.isVisible()
            report["composer"] = window.composer is not None
            report["sessionManagementControls"] = window.rename_button.isVisible() and window.delete_button.isVisible()
            report["thinkingSlider"] = window.thinking_slider.isVisible()
            report["reloadButton"] = window.reload_button.isVisible()
            from installation import discover
            from installer_ui import InstallationDialog
            report["installationManager"] = window.install_button.isVisible()
            installed = discover(window.config.agent_dir, window.config.node)
            report["installedPiVersion"] = installed.version
            manager = InstallationDialog(window)
            if installed.installed:
                manager.start_operation("install")
            report["existingInstallSkipped"] = installed.installed and manager.worker is None and "هیچ فایلی دانلود نشد" in manager.status.text()
            manager.close()
            manager.deleteLater()
            report.update(verify_uninstall_fixture())
            command = window.config.command(None) + ["--no-session", "--offline", "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files"]
            client.record.connect(record)
            client.failed.connect(finish)
            client.exited.connect(lambda code: finish(f"pi exited before replying: {code}") if not finished else None)
            client.started.connect(lambda: [client.send(name) for name in ("get_state", "get_available_thinking_levels", "get_commands", "get_session_stats")])
            timeout.timeout.connect(lambda: finish("Timed out waiting for pi RPC"))
            timeout.start(30000)
            client.start(command, str(Path.home()))
        except Exception as error:
            finish(error)

    QTimer.singleShot(100, begin)


def main():
    parser = argparse.ArgumentParser(description="Pi Chats desktop client")
    parser.add_argument("--self-test", metavar="REPORT_JSON", help=argparse.SUPPRESS)
    parser.add_argument("--smoke-test", metavar="REPORT_JSON", help=argparse.SUPPRESS)
    parser.add_argument("--no-auto-scan", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--manage-pi", action="store_true", help="Open pi installation and update controls")
    args = parser.parse_args()
    app = QApplication(sys.argv[:1])
    app.setApplicationName("Pi Chats")
    app.setApplicationDisplayName("Pi Chats")
    app.setOrganizationName("PiChats")
    app.setLayoutDirection(Qt.LayoutDirection.RightToLeft)
    apply_theme(app)
    app.setWindowIcon(app_icon())
    smoke_directory = None
    if args.smoke_test:
        import tempfile
        smoke_directory = tempfile.TemporaryDirectory(prefix="PiChats-ui-smoke-")
        isolated = Path(smoke_directory.name)
        QSettings.setDefaultFormat(QSettings.Format.IniFormat)
        QSettings.setPath(QSettings.Format.IniFormat, QSettings.Scope.UserScope, str(isolated / "preferences"))
        for name in ("PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "PI_CHATS_HOME"):
            os.environ.pop(name, None)
        os.environ["PATH"] = str(Path(os.environ.get("SystemRoot", "C:/Windows")) / "System32")
        os.environ["APPDATA"] = str(isolated / "appdata")
        os.environ["LOCALAPPDATA"] = str(isolated / "localappdata")
        config = Config(isolated / "agent", isolated / "sessions", "", isolated / "agent/bin/pi-launcher.js")
        window = MainWindow(config, auto_scan=False)
    else:
        window = MainWindow(auto_scan=not (args.self_test or args.no_auto_scan))

    def report_exception(kind, error, tb):
        detail = "".join(traceback.format_exception(kind, error, tb))
        try:
            location = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "PiChats"
            location.mkdir(exist_ok=True, parents=True)
            (location / "last-error.log").write_text(detail, encoding="utf-8")
        except OSError:
            pass
        if args.self_test or args.smoke_test:
            report_file = Path(args.self_test or args.smoke_test)
            report_file.parent.mkdir(parents=True, exist_ok=True)
            report_file.write_text(json.dumps({"success": False, "error": str(error)}, ensure_ascii=False), encoding="utf-8")
            app.exit(1)
        else:
            QMessageBox.critical(window, "خطای برنامه", str(error))

    sys.excepthook = report_exception
    window.show()
    if args.smoke_test:
        smoke_test(app, window, Path(args.smoke_test))
    elif args.self_test:
        self_test(app, window, Path(args.self_test))
    elif args.manage_pi:
        QTimer.singleShot(100, window.open_installation_manager)
    result = app.exec()
    if smoke_directory is not None:
        window.preferences.sync()
        smoke_directory.cleanup()
    return result


if __name__ == "__main__":
    raise SystemExit(main())
