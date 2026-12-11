"""Integration check against installed pi, using only disposable session files.
No model prompt, compaction or external API request is sent.
"""
import json
import os
import tempfile
import time
import uuid
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QSettings, Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from core import Config, parse_session
from session_ops import SessionTrash
from window import MainWindow


def main():
    app = QApplication.instance() or QApplication([])
    app.setLayoutDirection(Qt.LayoutDirection.RightToLeft)
    with tempfile.TemporaryDirectory(prefix="pi-chats-real-check-") as directory:
        root = Path(directory)
        sessions = root / "sessions"
        sessions.mkdir()
        QSettings.setDefaultFormat(QSettings.Format.IniFormat)
        QSettings.setPath(QSettings.Format.IniFormat, QSettings.Scope.UserScope, str(root / "prefs"))
        config = Config.load()
        config.session_dir = sessions
        normal_command = config.command
        config.command = lambda session: normal_command(session) + ["--offline", "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files"]
        session = sessions / "integration.jsonl"
        values = [{"type": "session", "version": 3, "id": str(uuid.uuid4()), "timestamp": "2026-01-01T00:00:00Z", "cwd": str(root)},
                  {"type": "message", "id": "user-1", "parentId": None, "timestamp": "2026-01-01T00:00:01Z", "message": {"role": "user", "content": "Local GUI integration fixture; do not send to a model.", "timestamp": 1767225601000}}]
        session.write_text("\n".join(json.dumps(e) for e in values) + "\n", encoding="utf-8")
        window = MainWindow(config, auto_scan=False)
        window.refresh = lambda: None
        window.show()
        window.select_session(parse_session(session))
        report = {}

        def wait(predicate, timeout=20000):
            deadline = time.monotonic() + timeout / 1000
            while time.monotonic() < deadline:
                app.processEvents()
                if predicate():
                    return
                QTest.qWait(20)
            raise RuntimeError("Real pi check timed out: " + window.log_view.toPlainText()[-5000:])

        try:
            window.reload_pi()
            wait(lambda: window.ready and not window.busy)
            report["realPiConnected"] = True
            report["supportedThinkingLevels"] = len(window.supported_thinking)
            report["commandDiscovery"] = "commands" in window.initialized
            window.rename_conversation("Pi Chats temporary integration test")
            wait(lambda: not window.busy)
            assert parse_session(session)["title"] == "Pi Chats temporary integration test"
            assert parse_session(session, True)["messages"][0]["text"] == values[1]["message"]["content"]
            report["nativeRenamePersists"] = True
            if len(window.supported_thinking) > 1:
                target = next(level for level in window.supported_thinking if level != window.current_thinking)
                window.request_action("set_thinking_level", level=target)
                wait(lambda: not window.busy and window.current_thinking == target)
                window.composer.setPlainText("unsent draft")
                window.reload_pi()
                wait(lambda: window.ready and not window.busy)
                assert window.current_thinking == target
                assert window.composer.toPlainText() == "unsent draft"
                report["thinkingPersistsAcrossReload"] = True
            window.preferences.setValue("autoCompaction", False)
            window.preferences.setValue("autoRetry", False)
            window.apply_pi_preferences()
            wait(lambda: window.runtime_state.get("autoCompactionEnabled") is False)
            report["runtimeSettings"] = True
            window.request_action("clone")
            wait(lambda: not window.busy and window.selected.get("file") != str(session))
            clone = Path(window.selected["file"])
            assert clone.is_file() and clone.resolve().is_relative_to(sessions.resolve())
            report["nativeClone"] = True
            before = clone.read_bytes()
            window.delete_conversation(confirmed=True)
            assert not clone.exists()
            trash = SessionTrash(sessions)
            restored = trash.restore(trash.entries()[0])
            assert restored.read_bytes() == before
            report["deleteAndRestoreExactBytes"] = True
            report["modelCalls"] = 0
            print(json.dumps({"success": True, **report}, indent=2))
        finally:
            window.busy = False
            window.close()
            QTest.qWait(100)


if __name__ == "__main__":
    main()
