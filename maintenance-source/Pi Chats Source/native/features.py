"""Session management and GUI controls backed by pi's RPC commands."""
from __future__ import annotations

import json
from pathlib import Path

from PySide6.QtCore import Qt, QTimer, QUrl
from PySide6.QtGui import QDesktopServices, QTextCursor, QTextDocument
from PySide6.QtWidgets import QApplication, QDialog, QFileDialog, QInputDialog, QMenu, QMessageBox

from core import Config, app_directory, messages_from_entries, parse_session, read_json
from dialogs import CommandsDialog, PreferencesDialog
from session_ops import SessionTrash, export_transcript

THINKING_NAMES = {"off": "خاموش", "minimal": "حداقلی", "low": "کم", "medium": "متوسط", "high": "زیاد", "xhigh": "خیلی زیاد", "max": "بیشینه"}


class WorkspaceFeatures:
    def init_features(self):
        self.supported_thinking = []
        self.current_thinking = "off"
        self.runtime_state = {}
        self.session_stats = {}
        self.pi_commands = []
        self.pending_action = None
        self.active_action = None
        self.want_stats_dialog = False
        self.pinned = set(self.preferences.value("pinnedSessions", [], type=list))
        try:
            self.saved_drafts = json.loads(self.preferences.value("drafts", "{}"))
            if not isinstance(self.saved_drafts, dict):
                self.saved_drafts = {}
        except (TypeError, ValueError):
            self.saved_drafts = {}
        self.thinking_timer = QTimer(self)
        self.thinking_timer.setSingleShot(True)
        self.thinking_timer.setInterval(300)
        self.thinking_timer.timeout.connect(self.commit_thinking)
        self.draft_timer = QTimer(self)
        self.draft_timer.setSingleShot(True)
        self.draft_timer.setInterval(600)
        self.draft_timer.timeout.connect(self.persist_draft)

    def update_feature_controls(self):
        selected = bool(self.selected)
        idle = selected and not self.busy
        saved = bool(selected and self.selected.get("file"))
        self.rename_button.setEnabled(idle)
        self.delete_button.setEnabled(idle and saved)
        self.pin_button.setEnabled(idle and saved)
        self.pin_button.setText("برداشتن سنجاق" if selected and self.selected.get("key") in self.pinned else "سنجاق")
        self.reload_button.setEnabled(idle)
        self.reload_button.setText("بارگذاری مجدد pi" if self.ready else "اتصال به pi")
        self.commands_button.setEnabled(not self.busy)
        self.restore_button.setEnabled(not self.busy)
        self.thinking_slider.setEnabled(self.ready and not self.busy and len(self.supported_thinking) > 1)

    def reset_feature_connection(self):
        self.thinking_timer.stop()
        self.supported_thinking = []
        self.pi_commands = []
        self.runtime_state = {}
        self.session_stats = {}
        self.thinking_slider.blockSignals(True)
        self.thinking_slider.setRange(0, 0)
        self.thinking_slider.blockSignals(False)
        self.thinking_slider.setEnabled(False)
        self.thinking_label.setText("پس از اتصال")
        self.usage_label.setText("")
        self.context_bar.setValue(0)
        self.context_bar.hide()

    def persist_draft(self):
        if self.selected:
            self.drafts[self.selected["key"]] = self.composer.toPlainText()
        if self.preferences.value("saveDrafts", True, type=bool):
            saved = {k: v[:100000] for k, v in self.drafts.items() if v and not k.startswith("new-")}
            self.preferences.setValue("drafts", json.dumps(dict(list(saved.items())[-100:]), ensure_ascii=False))
        else:
            self.preferences.remove("drafts")

    def apply_appearance(self):
        self.composer.enter_sends = self.preferences.value("enterSend", False, type=bool)
        self.composer.setPlaceholderText("پیامت را اینجا بنویس…\nEnter برای ارسال؛ Shift+Enter برای خط جدید" if self.composer.enter_sends else "پیامت را اینجا بنویس…\nCtrl+Enter برای ارسال؛ Enter برای خط جدید")
        self.log_view.setVisible(self.preferences.value("showLog", False, type=bool))
        self.log_button.setText("پنهان‌کردن فعالیت pi" if not self.log_view.isHidden() else "نمایش فعالیت pi")
        self.render(scroll_bottom=False)

    def apply_pi_preferences(self):
        if self.ready and self.rpc:
            for preference, command in (("autoCompaction", "set_auto_compaction"), ("autoRetry", "set_auto_retry")):
                if self.preferences.contains(preference):
                    self.rpc.send(command, enabled=self.preferences.value(preference, True, type=bool))

    def finish_connection(self):
        if self.ready or self.initialized != {"state", "entries", "commands", "thinking"}:
            return
        self.ready = True
        self.startup_timer.stop()
        self.log("Connected to pi RPC.")
        self.apply_pi_preferences()
        self.rpc.send("get_session_stats")
        if self.pending_action:
            self.dispatch_action()
        elif self.pending_text:
            self.submit_pending()
        else:
            self.set_busy(False)
            self.status_label.setText("متصل به pi · آماده")

    def reload_pi(self):
        if self.busy or not self.selected:
            return
        self.persist_draft()
        self.pending_action = None
        self.pending_text = None
        self.active_action = None
        self.banner.hide()
        self.disconnect_pi()
        try:
            self.connect_pi()
            self.status_label.setText("در حال بارگذاری مدل‌ها، افزونه‌ها و مکالمه…")
        except Exception as error:
            self.connection_failed(str(error))

    def request_action(self, command, **fields):
        if self.busy:
            return
        if not self.selected:
            self.show_error("ابتدا یک مکالمه انتخاب کنید.")
            return
        self.banner.hide()
        self.pending_action = (command, fields)
        self.set_busy(True)
        try:
            if self.ready and self.rpc and self.rpc.running:
                self.dispatch_action()
            else:
                self.disconnect_pi()
                self.connect_pi()
        except Exception as error:
            self.pending_action = None
            self.connection_failed(str(error))

    def dispatch_action(self):
        if not self.pending_action or not self.ready:
            return
        command, fields = self.pending_action
        self.pending_action = None
        request_id = self.rpc.send(command, **fields)
        self.active_action = (request_id, command, fields)
        self.set_busy(True)
        self.status_label.setText("در حال خلاصه‌سازی مکالمه…" if command == "compact" else "در حال اجرای درخواست…")

    def handle_feature_response(self, record):
        command, data = record.get("command"), record.get("data") or {}
        success = record.get("success", False)
        if self.active_action and record.get("id") == self.active_action[0]:
            _, operation, fields = self.active_action
            self.active_action = None
            self.set_busy(False)
            if not success:
                if self.pending_text and not self.composer.toPlainText():
                    self.composer.setPlainText(self.pending_text)
                self.pending_text = None
                self.show_error(str(record.get("error", "درخواست ناموفق بود.")))
                if self.rpc and self.rpc.running:
                    self.rpc.send("get_state")
                return True
            if data.get("cancelled"):
                self.status_label.setText("درخواست توسط افزونهٔ pi لغو شد")
                return True
            if operation == "set_session_name":
                self.selected["title"] = fields["name"]
                self.title_label.setText(fields["name"])
                self.refresh()
            elif operation == "set_thinking_level":
                self.current_thinking = fields["level"]
                self.sync_thinking_ui()
                if self.pending_text:
                    self.submit_pending()
                    return True
            elif operation in ("compact", "clone"):
                self.rpc.send_record({"type": "get_entries", "id": "sync-entries"})
                self._refresh_on_state = True
            elif operation == "get_session_stats":
                self.update_usage(data)
                self.stats_dialog()
            self.status_label.setText("انجام شد · متصل به pi")
            if self.rpc and self.rpc.running:
                self.rpc.send("get_state")
                self.rpc.send("get_session_stats")
            return True
        if command == "get_available_thinking_levels":
            self.initialized.add("thinking")
            self.supported_thinking = [level for level in data.get("levels", []) if level in THINKING_NAMES] if success else []
            self.sync_thinking_ui()
            return True
        if command == "get_commands":
            self.initialized.add("commands")
            self.pi_commands = data.get("commands", []) if success else []
            return True
        if command == "get_session_stats":
            if success:
                self.update_usage(data)
                if self.want_stats_dialog:
                    self.want_stats_dialog = False
                    self.stats_dialog()
            elif self.want_stats_dialog:
                self.want_stats_dialog = False
                self.show_error(str(record.get("error", "آمار دریافت نشد.")))
            return True
        if command == "get_entries" and record.get("id") == "sync-entries":
            if success:
                self.messages = messages_from_entries(data.get("entries", []), data.get("leafId"))
                self.render(scroll_bottom=False)
            return True
        if command == "set_auto_compaction" and success:
            self.runtime_state["autoCompactionEnabled"] = self.preferences.value("autoCompaction", True, type=bool)
            return True
        return False

    def sync_thinking_ui(self):
        levels = self.supported_thinking
        self.thinking_slider.blockSignals(True)
        self.thinking_slider.setRange(0, max(0, len(levels) - 1))
        self.thinking_slider.setValue(levels.index(self.current_thinking) if self.current_thinking in levels else 0)
        self.thinking_slider.blockSignals(False)
        self.thinking_label.setText(THINKING_NAMES.get(self.current_thinking, self.current_thinking) if levels else "در دسترس نیست")
        self.thinking_slider.setToolTip(" ← ".join(THINKING_NAMES[level] for level in levels) if len(levels) > 1 else "این مدل درجهٔ فکرکردن قابل تنظیم ندارد.")
        self.update_feature_controls()

    def thinking_changed(self, value):
        if value < len(self.supported_thinking):
            self.thinking_label.setText(THINKING_NAMES[self.supported_thinking[value]])
            if self.ready and not self.busy:
                self.thinking_timer.start()

    def commit_thinking(self):
        if self.ready and not self.busy and self.supported_thinking:
            level = self.supported_thinking[self.thinking_slider.value()]
            if level != self.current_thinking:
                self.request_action("set_thinking_level", level=level)

    def rename_conversation(self, title=None):
        if not self.selected or self.busy:
            return
        if not isinstance(title, str):
            title, ok = QInputDialog.getText(self, "تغییر عنوان مکالمه", "عنوان جدید:", text=self.selected["title"])
            if not ok:
                return
        title = title.strip()
        if not title:
            self.show_error("عنوان مکالمه نباید خالی باشد.")
            return
        self.request_action("set_session_name", name=title[:180])

    def delete_conversation(self, checked=False, *, confirmed=False):
        if self.busy or not self.selected or not self.selected.get("file"):
            return
        if not confirmed:
            dialog = QMessageBox(QMessageBox.Icon.Question, "حذف مکالمه", "این مکالمه از فهرست حذف شود؟\n\n" + self.selected["title"] + "\n\nفایل به بخش بازیابی برنامه منتقل می‌شود.", QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No, self)
            dialog.setTextFormat(Qt.TextFormat.PlainText)
            dialog.button(QMessageBox.StandardButton.Yes).setText("حذف مکالمه")
            dialog.button(QMessageBox.StandardButton.No).setText("انصراف")
            dialog.setDefaultButton(QMessageBox.StandardButton.No)
            if dialog.exec() != QMessageBox.StandardButton.Yes:
                return
        selected = dict(self.selected)
        self.persist_draft()
        self.disconnect_pi()
        try:
            SessionTrash(self.config.session_dir).remove(Path(selected["file"]), selected["title"])
        except (OSError, ValueError) as error:
            self.show_error(str(error))
            self.set_busy(False)
            return
        self.sessions = [s for s in self.sessions if s["key"] != selected["key"]]
        self.clear_selection()
        self.filter_list()
        self.refresh()
        self.status_label.setText("مکالمه حذف شد؛ از «بازیابی حذف‌شده‌ها» می‌توانی آن را برگردانی.")

    def clear_selection(self):
        self.selected = None
        self.messages = []
        self.pending_action = None
        self.active_action = None
        self.pending_text = None
        self.composer.clear()
        self.composer.setEnabled(False)
        self.title_label.setText("از کجا ادامه بدهیم؟")
        self.path_label.setText("یک مکالمه انتخاب کن یا مکالمهٔ جدید بساز.")
        self.set_busy(False)
        self.render(scroll_bottom=False)

    def restore_deleted(self):
        if self.busy:
            return
        trash = SessionTrash(self.config.session_dir)
        records = trash.entries()
        if not records:
            self.show_error("مکالمهٔ حذف‌شده‌ای برای بازیابی وجود ندارد.")
            return
        names = [f"{index + 1}. {record.get('title') or Path(record['original']).name}" for index, record in enumerate(records)]
        value, ok = QInputDialog.getItem(self, "بازیابی مکالمه", "مکالمهٔ موردنظر:", names, editable=False)
        if not ok:
            return
        try:
            file = trash.restore(records[names.index(value)])
            self.refresh()
            session = parse_session(file)
            if session:
                self.select_session(session)
            self.status_label.setText("مکالمه با موفقیت بازیابی شد")
        except (OSError, ValueError) as error:
            self.show_error(str(error))

    def toggle_pin(self):
        if not self.selected or not self.selected.get("file") or self.busy:
            return
        key = self.selected["key"]
        if key in self.pinned:
            self.pinned.remove(key)
        else:
            self.pinned.add(key)
        self.preferences.setValue("pinnedSessions", sorted(self.pinned))
        self.filter_list()
        self.update_feature_controls()

    def session_context_menu(self, position):
        item = self.list_widget.itemAt(position)
        if not item or self.busy:
            return
        self.list_widget.setCurrentItem(item)
        menu = QMenu(self)
        menu.addAction("تغییر عنوان", self.rename_conversation)
        menu.addAction("سنجاق / برداشتن سنجاق", self.toggle_pin)
        menu.addAction("ذخیرهٔ متن مکالمه", self.export_conversation)
        menu.addSeparator()
        menu.addAction("حذف مکالمه", self.delete_conversation)
        menu.exec(self.list_widget.mapToGlobal(position))

    def export_conversation(self):
        if not self.selected:
            return
        file, selected_filter = QFileDialog.getSaveFileName(self, "ذخیرهٔ متن مکالمه", "conversation.html", "HTML (*.html);;Text (*.txt)")
        if not file:
            return
        target = Path(file)
        if not target.suffix:
            target = target.with_suffix(".txt" if selected_filter.startswith("Text") else ".html")
        if target.suffix.lower() not in (".html", ".txt"):
            self.show_error("خروجی را با پسوند .html یا .txt ذخیره کنید.")
            return
        try:
            export_transcript(target, self.title_label.text(), self.messages)
            self.status_label.setText("خروجی مکالمه ذخیره شد")
        except OSError as error:
            self.show_error(str(error))

    def copy_last_reply(self):
        message = next((m for m in reversed(self.messages) if m.get("role") == "assistant" and m.get("text")), None)
        if message:
            QApplication.clipboard().setText(message["text"])
            self.status_label.setText("آخرین پاسخ کپی شد")
        else:
            self.show_error("هنوز پاسخی برای کپی‌کردن وجود ندارد.")

    def find_next(self, text=None):
        value = self.find_input.text()
        if not value:
            return
        if not self.transcript.find(value):
            cursor = self.transcript.textCursor()
            cursor.movePosition(QTextCursor.MoveOperation.Start)
            self.transcript.setTextCursor(cursor)
            self.transcript.find(value)

    def show_find(self):
        self.find_row.show()
        self.find_input.setFocus()
        self.find_input.selectAll()

    def update_usage(self, stats):
        self.session_stats = stats
        usage = stats.get("contextUsage") or {}
        percent = usage.get("percent")
        tokens = (stats.get("tokens") or {}).get("total", 0)
        parts = [f"توکن: {tokens:,}"] if tokens else []
        if isinstance(percent, (int, float)):
            parts.insert(0, f"زمینه: {percent:.0f}٪")
            self.context_bar.setValue(max(0, min(100, round(percent))))
            self.context_bar.show()
        else:
            self.context_bar.hide()
        self.usage_label.setText(" · ".join(parts))
        self.usage_label.setToolTip("مصرف ثبت‌شده توسط pi؛ جزئیات از «آمار مکالمه» در ابزارها قابل مشاهده است.")

    def show_stats(self):
        if self.ready:
            self.want_stats_dialog = True
            self.rpc.send("get_session_stats")
        else:
            self.request_action("get_session_stats")

    def stats_dialog(self):
        data = self.session_stats
        tokens = data.get("tokens") or {}
        context = data.get("contextUsage") or {}
        lines = ["پیام‌های کاربر: " + str(data.get("userMessages", 0)), "پاسخ‌های دستیار: " + str(data.get("assistantMessages", 0)),
                 "فراخوانی ابزار: " + str(data.get("toolCalls", 0)), "توکن کل: " + f"{tokens.get('total', 0):,}",
                 "توکن ورودی: " + f"{tokens.get('input', 0):,}", "توکن خروجی: " + f"{tokens.get('output', 0):,}",
                 "هزینهٔ گزارش‌شده توسط pi: $" + f"{data.get('cost', 0):.4f}"]
        if context.get("contextWindow"):
            lines.append("ظرفیت زمینه: " + f"{context['contextWindow']:,}")
        QMessageBox.information(self, "آمار مکالمه", "\n\n".join(lines))

    def show_commands(self):
        builtins = [
            ("reload", "اتصال / بارگذاری مجدد pi", "/reload · بازخوانی مدل‌ها و افزونه‌ها با حفظ مکالمه"),
            ("rename", "تغییر عنوان مکالمه", "/name · نام‌گذاری در خود pi"),
            ("thinking", "تنظیم درجهٔ فکرکردن", "استفاده از نوار سطح‌های پشتیبانی‌شدهٔ مدل"),
            ("model", "انتخاب مدل", "/model · فهرست مدل‌های نصب فعلی"),
            ("compact", "خلاصه‌سازی تاریخچه", "/compact · کاهش زمینه با کمک مدل"),
            ("clone", "ساخت کپی از مکالمه", "/clone · ادامه در یک جلسهٔ جداگانه"),
            ("export", "خروجی مکالمه", "/export · ذخیره به‌صورت HTML یا متن"),
            ("copy", "کپی آخرین پاسخ", "/copy"),
            ("stats", "آمار مصرف مکالمه", "/session · توکن، ظرفیت زمینه و هزینهٔ گزارش‌شده"),
            ("find", "جست‌وجو در متن مکالمه", "Ctrl+F"),
            ("folder", "بازکردن پوشهٔ پروژه", "نمایش پوشه در File Explorer"),
            ("newfolder", "گفت‌وگوی جدید در پوشهٔ دیگر", "Ctrl+Shift+N · انتخاب پوشهٔ پروژه"),
            ("restore", "بازیابی مکالمهٔ حذف‌شده", "برگرداندن فایل اصلی بدون بازنویسی نسخهٔ موجود"),
            ("settings", "تنظیمات برنامه و pi", "/settings · ظاهر، ارسال پیام و رفتار خودکار"),
            ("installation", "نصب، به‌روزرسانی و حذف pi", "مدیریت pi · تشخیص نصب، دریافت نسخهٔ رسمی و به‌روزرسانی مدل‌ها و افزونه‌ها"),
        ]
        entries = [{"kind": "action", "name": name, "title": title, "description": description} for name, title, description in builtins]
        entries += [{"kind": "command", "name": c["name"], "title": "/" + c["name"], "description": c.get("description", "") + " · " + c.get("source", "")} for c in self.pi_commands if c.get("name")]
        dialog = CommandsDialog(entries, self.ready, self)
        if dialog.exec() == QDialog.DialogCode.Accepted and dialog.chosen:
            self.run_command_choice(dialog.chosen)

    def run_command_choice(self, entry):
        if entry["kind"] == "command":
            current = self.composer.toPlainText().strip()
            self.composer.setPlainText("/" + entry["name"] + " " + current)
            self.composer.setFocus()
            cursor = self.composer.textCursor()
            cursor.movePosition(QTextCursor.MoveOperation.End)
            self.composer.setTextCursor(cursor)
            return
        action = entry["name"]
        actions = {"reload": self.reload_pi, "rename": self.rename_conversation, "thinking": self.focus_thinking,
                   "model": self.focus_model, "compact": lambda: self.request_action("compact"), "clone": lambda: self.request_action("clone"),
                   "export": self.export_conversation, "copy": self.copy_last_reply, "stats": self.show_stats, "find": self.show_find,
                   "folder": self.open_project, "restore": self.restore_deleted, "newfolder": self.new_chat_choose, "settings": self.settings, "installation": self.open_installation_manager}
        if action in actions:
            actions[action]()

    def focus_thinking(self):
        if not self.ready:
            self.reload_pi()
        else:
            self.thinking_slider.setFocus()

    def focus_model(self):
        if not self.ready:
            self.reload_pi()
        else:
            self.models.showPopup()

    def open_project(self):
        if self.selected and Path(self.selected["cwd"]).is_dir():
            QDesktopServices.openUrl(QUrl.fromLocalFile(self.selected["cwd"]))

    def handle_local_command(self, text):
        if not text.startswith("/"):
            return False
        command, _, argument = text.partition(" ")
        argument = argument.strip()
        actions = {"/reload": self.reload_pi, "/settings": self.settings, "/name": lambda: self.rename_conversation(argument or None),
                   "/rename": lambda: self.rename_conversation(argument or None), "/compact": lambda: self.request_action("compact", **({"customInstructions": argument} if argument else {})),
                   "/clone": lambda: self.request_action("clone"), "/export": self.export_conversation, "/copy": self.copy_last_reply,
                   "/session": self.show_stats, "/stats": self.show_stats, "/model": self.focus_model, "/resume": self.search.setFocus,
                   "/new": self.new_chat, "/commands": self.show_commands, "/help": self.show_commands, "/hotkeys": self.show_commands}
        if command in ("/thinking", "/thinking-level"):
            if not argument:
                self.focus_thinking()
            elif argument in self.supported_thinking:
                self.request_action("set_thinking_level", level=argument)
            else:
                self.show_error("این درجه در مدل فعلی در دسترس نیست؛ از نوار درجهٔ فکرکردن استفاده کنید.")
        elif command in actions:
            actions[command]()
        elif command in ("/login", "/logout", "/quit", "/exit"):
            self.show_error("ورود و خروج حساب را در خود pi انجام دهید. برای بستن برنامه از دکمهٔ بستن پنجره استفاده کنید.")
        else:
            return False
        self.composer.clear()
        return True

    def open_installation_manager(self):
        if self.busy:
            return
        from installer_ui import InstallationDialog
        dialog = InstallationDialog(self)
        self.installation_dialog = dialog
        try:
            dialog.exec()
        finally:
            self.installation_dialog = None
        if dialog.reconnect_when_closed and dialog.info.ready and self.selected:
            self.reload_pi()
        dialog.deleteLater()

    def advanced_settings(self):
        if self.busy:
            return
        dialog = PreferencesDialog(self.config, self.preferences, self.runtime_state, self)
        if dialog.exec() != QDialog.DialogCode.Accepted:
            return
        values = dialog.connection_values()
        # Unchanged or empty paths are fine: pi/Node may not be installed yet, and the
        # other preferences in this dialog must still be savable in that case.
        agent_ok = not values["agentDir"] or values["agentDir"] == str(self.config.agent_dir) or Path(values["agentDir"]).is_dir()
        node_ok = not values["nodePath"] or values["nodePath"] == self.config.node or Path(values["nodePath"]).is_file()
        if not agent_ok or not node_ok:
            self.show_error("مسیر پوشهٔ agent یا node.exe معتبر نیست.")
            return
        changed = (str(self.config.agent_dir) != values["agentDir"] or str(self.config.session_dir) != values["sessionDir"] or self.config.node != values["nodePath"])
        if changed:
            self.persist_draft()
            config_file = app_directory() / "config.json"
            config = read_json(config_file)
            config.update(values)
            config_file.parent.mkdir(parents=True, exist_ok=True)
            config_file.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
            self.disconnect_pi()
            self.config = Config.load()
            self.storage_label.setText(str(self.config.session_dir))
            self.restore_button.setToolTip("پوشهٔ گفت‌وگوها:\n" + str(self.config.session_dir))
            self.clear_selection()
            self.refresh()
        for key, value in dialog.preference_values().items():
            self.preferences.setValue(key, value)
        self.persist_draft()
        self.apply_appearance()
        self.apply_pi_preferences()
        self.status_label.setText("تنظیمات ذخیره شد")
