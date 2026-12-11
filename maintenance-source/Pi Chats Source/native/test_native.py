import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QSettings, Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QDialog

from core import Config, SessionIndex, branch_entries, message_text, parse_jsonl, parse_session
from window import MainWindow
from session_ops import SessionTrash, export_transcript
from dialogs import PreferencesDialog, CommandsDialog


def fixture(file, cwd):
    values = [{"type": "session", "version": 3, "id": "fixture", "cwd": str(cwd)},
              {"type": "message", "id": "a", "parentId": None, "message": {"role": "user", "content": "پیام قبلی"}},
              {"type": "message", "id": "b", "parentId": "a", "message": {"role": "assistant", "content": [{"type": "text", "text": "پاسخ قبلی"}]}}]
    file.write_text("\n".join(json.dumps(v, ensure_ascii=False) for v in values) + "\n", encoding="utf-8")
    return values


class CoreTests(unittest.TestCase):
    def test_branch_and_unicode_json_framing(self):
        entries = [{"type": "session", "id": "header"}, {"type": "message", "id": "a", "parentId": None},
                   {"type": "message", "id": "discard", "parentId": "a"}, {"type": "message", "id": "active", "parentId": "a"}]
        self.assertEqual([e["id"] for e in branch_entries(entries)], ["a", "active"])
        self.assertEqual(branch_entries(entries, None), [])
        value = {"type": "message", "message": {"role": "user", "content": "a\u2028b\u2029c"}}
        parsed, invalid = parse_jsonl((json.dumps(value, ensure_ascii=False) + "\n{partial").encode())
        self.assertEqual(len(parsed), 1)
        self.assertEqual(invalid, 1)
        self.assertEqual(parsed[0], value)

    def test_archive_index_handles_updates_and_deleted_sessions(self):
        with tempfile.TemporaryDirectory(prefix="pi-native-index-") as directory:
            root = Path(directory)
            file = root / "session.jsonl"
            fixture(file, root)
            before = file.read_bytes()
            index = SessionIndex()
            sessions, errors = index.scan(root)
            self.assertEqual(len(sessions), 1)
            self.assertEqual(errors, 0)
            self.assertIn("پیام قبلی", sessions[0]["search"])
            self.assertEqual(file.read_bytes(), before)
            with file.open("a", encoding="utf-8") as stream:
                stream.write(json.dumps({"type": "session_info", "id": "n", "parentId": "b", "name": "نام تازه"}, ensure_ascii=False) + "\n")
            self.assertEqual(index.scan(root)[0][0]["title"], "نام تازه")
            file.unlink()
            self.assertEqual(index.scan(root)[0], [])

    def test_delete_restore_preserves_bytes_and_blocks_overwrite(self):
        with tempfile.TemporaryDirectory(prefix="pi-native-trash-") as directory:
            root = Path(directory) / "sessions"
            root.mkdir()
            file = root / "history.jsonl"
            fixture(file, root)
            before = file.read_bytes()
            trash = SessionTrash(root)
            trash.remove(file, "آزمایش")
            self.assertFalse(file.exists())
            self.assertEqual(SessionIndex().scan(root)[0], [])
            record = trash.entries()[0]
            file.write_text("new data", encoding="utf-8")
            with self.assertRaises(FileExistsError):
                trash.restore(record)
            self.assertEqual(file.read_text(), "new data")
            file.unlink()
            self.assertEqual(trash.restore(record).resolve(), file.resolve())
            self.assertEqual(file.read_bytes(), before)
            self.assertEqual(trash.entries(), [])
            outside = Path(directory) / "outside.jsonl"
            fixture(outside, root)
            with self.assertRaises(ValueError):
                trash.remove(outside)
            self.assertTrue(outside.exists())

    def test_export_escapes_html_and_keeps_full_unicode_text(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "conversation.html"
            content = "سلام <script>alert(1)</script>\n" + "x" * 20000
            export_transcript(file, "عنوان <test>", [{"role": "user", "text": content}])
            saved = file.read_text(encoding="utf-8-sig")
            self.assertIn("&lt;script&gt;", saved)
            self.assertNotIn("<script>", saved)
            self.assertIn("x" * 20000, saved)
            plain = file.with_suffix(".txt")
            export_transcript(plain, "عنوان", [{"role": "user", "text": content}])
            self.assertIn(content, plain.read_text(encoding="utf-8-sig"))


class WindowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])
        cls.app.setLayoutDirection(Qt.LayoutDirection.RightToLeft)
        cls.settings_temp = tempfile.TemporaryDirectory(prefix="pi-native-settings-")
        QSettings.setDefaultFormat(QSettings.Format.IniFormat)
        QSettings.setPath(QSettings.Format.IniFormat, QSettings.Scope.UserScope, cls.settings_temp.name)

    @classmethod
    def tearDownClass(cls):
        cls.settings_temp.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="pi-native-ui O'Brien ")
        self.root = Path(self.temp.name)
        self.file = self.root / "it's a session.jsonl"
        fixture(self.file, self.root)
        config = Config(self.root, self.root, sys.executable, Path(__file__).parent / "fake_pi.py")
        config.command = lambda session: [sys.executable, str(Path(__file__).parent / "fake_pi.py"), str(self.file)]
        self.window = MainWindow(config, auto_scan=False)
        self.window.refresh = lambda: None
        self.window.show()
        self.window.select_session(parse_session(self.file))
        QTest.qWait(30)

    def tearDown(self):
        self.window.busy = False
        self.window.close()
        QTest.qWait(100)
        shutil.rmtree(SessionTrash(self.root).directory, ignore_errors=True)
        self.temp.cleanup()

    def wait_for(self, predicate, timeout=8000):
        deadline = time.monotonic() + timeout / 1000
        while time.monotonic() < deadline:
            self.app.processEvents()
            if predicate():
                return
            QTest.qWait(15)
        self.fail("Timed out: " + self.window.log_view.toPlainText())

    def send(self, text):
        self.window.composer.setPlainText(text)
        self.window.send_message()

    def test_send_streaming_final_message_and_exact_user_text(self):
        original = self.file.read_bytes()
        text = 'پیام فارسی\nwith quotes " and U+2028:\u2028next'
        self.window.composer.setPlainText(text)
        composed = self.window.composer.toPlainText()
        self.window.send_message()
        records = []
        self.window.rpc.record.connect(records.append)
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        users = [m for m in self.window.messages if m["role"] == "user"]
        self.assertEqual(len(users), 2)
        self.assertEqual(users[-1]["text"], composed)
        self.assertTrue(any("\u2028" in r.get("assistantMessageEvent", {}).get("delta", "") for r in records))
        self.assertEqual(self.window.messages[-1]["text"], "پاسخ نهایی از pi")
        self.assertIn("test_tool", self.window.log_view.toPlainText())
        self.assertEqual(self.file.read_bytes(), original)
        self.assertTrue(self.window.send_button.isEnabled())
        self.assertTrue(self.window.composer.toPlainText() == "")

    def test_rejected_prompt_restores_draft(self):
        self.send("reject")
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.assertEqual(self.window.composer.toPlainText(), "reject")
        self.assertFalse(any(m.get("optimistic") for m in self.window.messages))
        self.assertIn("Test prompt rejection", self.window.banner.text())

    def test_agent_end_is_not_idle_and_abort_works(self):
        self.send("long")
        self.wait_for(lambda: any("سلام" in m["text"] for m in self.window.messages))
        QTest.qWait(100)
        self.assertTrue(self.window.busy)
        self.assertFalse(self.window.list_widget.isEnabled())
        self.window.abort()
        self.wait_for(lambda: not self.window.busy)
        self.assertTrue(self.window.list_widget.isEnabled())

    def test_handled_command_does_not_leave_unsaved_user_message(self):
        before = len(self.window.messages)
        self.send("handled")
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.assertEqual(len(self.window.messages), before)
        self.assertFalse(any(m.get("optimistic") for m in self.window.messages))

    def test_new_session_joins_archive_after_first_save(self):
        self.window.selected = {"key": "new-fixture", "file": str(self.file), "cwd": str(self.root), "title": "new"}
        self.window.index_ready([parse_session(self.file)], 0)
        self.assertEqual(self.window.selected["key"], parse_session(self.file)["key"])
        self.assertEqual(self.window.list_widget.currentItem().data(Qt.ItemDataRole.UserRole)["file"], str(self.file))

    def test_provider_error_shown_without_disabling_next_message(self):
        self.send("error")
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.assertIn("Test provider error", self.window.banner.text())
        self.assertTrue(self.window.send_button.isEnabled())

    def test_settings_and_extension_confirm_cancellation(self):
        self.window.extension_ui({"type": "extension_ui_request", "id": "notify", "method": "notify", "message": "warning", "notifyType": "warning"})
        self.assertEqual(self.window.banner.text(), "warning")
        self.window.extension_ui({"type": "extension_ui_request", "id": "set-text", "method": "set_editor_text", "text": "پیش‌نویس"})
        self.assertEqual(self.window.composer.toPlainText(), "پیش‌نویس")
        self.window.extension_ui({"type": "extension_ui_request", "id": "confirm", "method": "confirm", "title": "Test", "message": "Do not approve", "timeout": 50})

    def test_process_crash_recovers_with_next_send(self):
        self.send("hello")
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.window.rpc.process.kill()
        self.wait_for(lambda: not self.window.ready)
        self.send("retry")
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.assertEqual(self.window.messages[-1]["text"], "پاسخ نهایی از pi")

    def test_rename_uses_rpc_and_preserves_history(self):
        original = self.file.read_bytes()
        title = 'عنوان فارسی "quoted"'
        self.window.rename_conversation(title)
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.assertEqual(parse_session(self.file)["title"], title)
        self.assertTrue(self.file.read_bytes().startswith(original))
        self.assertEqual(self.window.title_label.text(), title)
        self.assertEqual(len(self.window.messages), 2)

    def test_delete_and_restore_from_window(self):
        original = self.file.read_bytes()
        self.window.delete_conversation(confirmed=True)
        self.assertFalse(self.file.exists())
        self.assertIsNone(self.window.selected)
        self.assertFalse(self.window.send_button.isEnabled())
        record = SessionTrash(self.root).entries()[0]
        with patch("features.QInputDialog.getItem", return_value=("1. " + record["title"], True)):
            self.window.restore_deleted()
        self.assertEqual(self.file.read_bytes(), original)
        self.assertIsNotNone(self.window.selected)

    def test_thinking_slider_and_model_capabilities(self):
        self.window.reload_pi()
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.assertEqual(self.window.supported_thinking[-1], "max")
        self.assertEqual(self.window.thinking_slider.value(), 3)
        self.window.thinking_slider.setValue(4)
        self.wait_for(lambda: self.window.current_thinking == "high" and not self.window.busy)
        self.window.change_model(1)
        self.wait_for(lambda: self.window.supported_thinking == ["off"])
        self.assertFalse(self.window.thinking_slider.isEnabled())

    def test_immediate_send_applies_slider_before_prompt(self):
        self.window.reload_pi()
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        records = []
        self.window.rpc.record.connect(records.append)
        self.window.thinking_slider.setValue(4)
        self.send("message immediately after moving slider")
        self.wait_for(lambda: not self.window.busy)
        self.assertEqual(self.window.current_thinking, "high")
        replies = [r.get("command") for r in records if r.get("type") == "response"]
        self.assertLess(replies.index("set_thinking_level"), replies.index("prompt"))

    def test_enter_send_preference(self):
        self.window.preferences.setValue("enterSend", True)
        self.window.apply_appearance()
        self.window.composer.setPlainText("ارسال با اینتر")
        QTest.keyClick(self.window.composer, Qt.Key.Key_Return)
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.assertEqual(self.window.messages[-2]["text"], "ارسال با اینتر")
        self.assertIn("Shift+Enter", self.window.composer.placeholderText())
        self.window.preferences.setValue("enterSend", False)

    def test_reload_preserves_draft_and_history(self):
        self.window.composer.setPlainText("پیش‌نویس باقی بماند")
        self.window.reload_pi()
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        first_pid = self.window.rpc.process.processId()
        self.window.reload_pi()
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.assertNotEqual(first_pid, self.window.rpc.process.processId())
        self.assertEqual(self.window.composer.toPlainText(), "پیش‌نویس باقی بماند")
        self.assertEqual(self.window.messages[0]["text"], "پیام قبلی")

    def test_commands_are_discovered_and_unknown_slashes_are_not_prompts(self):
        self.window.reload_pi()
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.assertEqual(self.window.pi_commands[0]["name"], "test-extension")
        self.window.run_command_choice({"kind": "command", "name": "test-extension"})
        self.assertTrue(self.window.composer.toPlainText().startswith("/test-extension"))
        before = len(self.window.messages)
        self.window.send_message()
        self.wait_for(lambda: not self.window.busy)
        self.assertEqual(len(self.window.messages), before)
        self.send("/not-a-real-command")
        self.wait_for(lambda: not self.window.busy)
        self.assertEqual(self.window.composer.toPlainText(), "/not-a-real-command")
        self.assertIn("در دسترس نیست", self.window.banner.text())
        self.assertEqual(len(self.window.messages), before)

    def test_native_name_command_is_not_sent_to_model(self):
        self.send("/name عنوان از فرمان")
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.assertEqual(parse_session(self.file)["title"], "عنوان از فرمان")
        self.assertEqual(len(self.window.messages), 2)

    def test_pinning_and_draft_preferences(self):
        session = dict(self.window.selected)
        other = {**session, "key": "other", "title": "دیگر", "updated": session["updated"] + 20}
        self.window.sessions = [other, session]
        self.window.toggle_pin()
        self.assertEqual(self.window.list_widget.item(0).data(Qt.ItemDataRole.UserRole)["key"], session["key"])
        self.window.composer.setPlainText("پیش‌نویس ذخیره‌شده")
        self.window.persist_draft()
        saved = json.loads(self.window.preferences.value("drafts"))
        self.assertEqual(saved[session["key"]], "پیش‌نویس ذخیره‌شده")

    def test_preferences_and_usage_use_rpc(self):
        self.window.reload_pi()
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.wait_for(lambda: self.window.session_stats.get("tokens", {}).get("total") == 240)
        self.assertEqual(self.window.context_bar.value(), 35)
        self.window.preferences.setValue("autoCompaction", False)
        self.window.preferences.setValue("autoRetry", False)
        self.window.apply_pi_preferences()
        self.wait_for(lambda: self.window.runtime_state.get("autoCompactionEnabled") is False)
        dialog = PreferencesDialog(self.window.config, self.window.preferences, self.window.runtime_state, self.window)
        self.assertFalse(dialog.auto_compact.isChecked())
        self.assertFalse(dialog.auto_retry.isChecked())
        dialog.close()

    def test_busy_session_cannot_be_deleted(self):
        self.send("long")
        self.wait_for(lambda: any("سلام" in m["text"] for m in self.window.messages))
        original = self.file.read_bytes()
        self.window.delete_conversation(confirmed=True)
        self.assertEqual(self.file.read_bytes(), original)
        self.window.abort()
        self.wait_for(lambda: not self.window.busy)

    def test_model_change_and_native_layout(self):
        self.send("hello")
        self.wait_for(lambda: self.window.ready and not self.window.busy)
        self.wait_for(lambda: self.window.models.count() == 2)
        self.window.change_model(1)
        self.wait_for(lambda: self.window.connected_model == ("test", "second-model"))
        self.assertTrue(self.window.composer.geometry().height() >= 70)
        self.assertTrue(self.window.send_button.geometry().width() > 70)
        self.assertGreater(self.window.transcript.geometry().height(), 200)


if __name__ == "__main__":
    unittest.main(verbosity=2)
