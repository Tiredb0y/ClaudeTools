from PySide6.QtCore import Qt
from PySide6.QtWidgets import (QCheckBox, QComboBox, QDialog, QDialogButtonBox, QFileDialog, QFormLayout,
    QHBoxLayout, QLabel, QLineEdit, QListWidget, QListWidgetItem, QPushButton, QSpinBox, QTabWidget, QVBoxLayout, QWidget)
from core import read_json


def plain(text):
    widget = QLabel(str(text))
    widget.setTextFormat(Qt.TextFormat.PlainText)
    widget.setWordWrap(True)
    return widget


class PreferencesDialog(QDialog):
    def __init__(self, config, preferences, runtime, parent=None):
        super().__init__(parent)
        self.setWindowTitle("تنظیمات Pi Chats")
        self.resize(700, 430)
        layout = QVBoxLayout(self)
        tabs = QTabWidget()
        layout.addWidget(tabs)
        appearance = QWidget()
        form = QFormLayout(appearance)
        form.setVerticalSpacing(18)
        self.font_size = QSpinBox()
        self.font_size.setRange(11, 22)
        self.font_size.setValue(preferences.value("fontSize", 13, type=int))
        form.addRow("اندازهٔ متن پیام‌ها", self.font_size)
        self.enter_send = QCheckBox("ارسال با Enter؛ رفتن به خط جدید با Shift+Enter")
        self.enter_send.setChecked(preferences.value("enterSend", False, type=bool))
        form.addRow(self.enter_send)
        self.show_log = QCheckBox("پنل فعالیت pi هنگام بازشدن برنامه نمایش داده شود")
        self.show_log.setChecked(preferences.value("showLog", False, type=bool))
        form.addRow(self.show_log)
        self.save_drafts = QCheckBox("پیش‌نویس مکالمه‌ها روی همین کامپیوتر ذخیره شود")
        self.save_drafts.setChecked(preferences.value("saveDrafts", True, type=bool))
        form.addRow(self.save_drafts)
        form.addRow(plain("میانبرها: Ctrl+Enter ارسال · Ctrl+K جست‌وجوی مکالمه · Ctrl+F جست‌وجو در متن · F2 تغییر عنوان · Ctrl+R بارگذاری مجدد pi"))
        tabs.addTab(appearance, "ظاهر و نوشتن")
        pi = QWidget()
        pi_form = QFormLayout(pi)
        pi_form.setVerticalSpacing(18)
        pi_form.addRow(plain("این تنظیم‌ها پس از اتصال، با فرمان رسمی به pi فرستاده می‌شوند. درجهٔ فکرکردن از نوار صفحهٔ اصلی تنظیم می‌شود."))
        pi_settings = read_json(config.agent_dir / "settings.json")
        compact_default = (pi_settings.get("compaction") or {}).get("enabled", True)
        retry_default = (pi_settings.get("retry") or {}).get("enabled", True)
        self.auto_compact = QCheckBox("خلاصه‌سازی خودکار تاریخچه هنگام پرشدن زمینه")
        self.auto_compact.setChecked(runtime.get("autoCompactionEnabled", preferences.value("autoCompaction", compact_default, type=bool)))
        pi_form.addRow(self.auto_compact)
        self.auto_retry = QCheckBox("تلاش مجدد خودکار هنگام خطای موقت مدل")
        self.auto_retry.setChecked(preferences.value("autoRetry", retry_default, type=bool))
        pi_form.addRow(self.auto_retry)
        pi_form.addRow(plain("دکمهٔ «بارگذاری مجدد pi» فرایند متعلق به این برنامه را دوباره اجرا می‌کند؛ مدل‌ها و افزونه‌ها مجدداً خوانده می‌شوند و مکالمه و پیش‌نویس حفظ می‌شوند."))
        tabs.addTab(pi, "رفتار pi")
        connection = QWidget()
        connection_form = QFormLayout(connection)
        self.fields = {}
        for key, title, value, is_file in [("agentDir", "پوشهٔ agent", str(config.agent_dir), False),
                                         ("sessionDir", "پوشهٔ مکالمه‌ها", str(config.session_dir), False),
                                         ("nodePath", "فایل node.exe", config.node, True)]:
            row = QWidget()
            row_layout = QHBoxLayout(row)
            row_layout.setContentsMargins(0, 0, 0, 0)
            edit = QLineEdit(value)
            edit.setLayoutDirection(Qt.LayoutDirection.LeftToRight)
            self.fields[key] = edit
            browse = QPushButton("انتخاب…")
            browse.clicked.connect(lambda _, field=edit, file=is_file: self.browse(field, file))
            row_layout.addWidget(edit, 1)
            row_layout.addWidget(browse)
            connection_form.addRow(title, row)
        connection_form.addRow(plain("حساب و کلیدهای API از نصب فعلی pi خوانده می‌شوند. ورود و تمدید ورود حساب، در صورت نیاز، با /login در خود pi انجام می‌شود."))
        tabs.addTab(connection, "مسیر اتصال")
        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Save | QDialogButtonBox.StandardButton.Cancel)
        buttons.button(QDialogButtonBox.StandardButton.Save).setText("ذخیره")
        buttons.button(QDialogButtonBox.StandardButton.Cancel).setText("انصراف")
        buttons.accepted.connect(self.accept)
        buttons.rejected.connect(self.reject)
        layout.addWidget(buttons)

    def browse(self, field, is_file):
        value = QFileDialog.getOpenFileName(self, "انتخاب node.exe", field.text(), "Executable (*.exe)")[0] if is_file else QFileDialog.getExistingDirectory(self, "انتخاب پوشه", field.text())
        if value:
            field.setText(value)

    def connection_values(self):
        return {key: field.text().strip() for key, field in self.fields.items()}

    def preference_values(self):
        return {"fontSize": self.font_size.value(), "enterSend": self.enter_send.isChecked(), "showLog": self.show_log.isChecked(),
                "saveDrafts": self.save_drafts.isChecked(), "autoCompaction": self.auto_compact.isChecked(), "autoRetry": self.auto_retry.isChecked()}


class CommandsDialog(QDialog):
    def __init__(self, entries, connected, parent=None):
        super().__init__(parent)
        self.setWindowTitle("ابزارها و فرمان‌های pi")
        self.resize(650, 540)
        self.entries = entries
        self.chosen = None
        layout = QVBoxLayout(self)
        layout.addWidget(plain("ابزارهای برنامه را اجرا کنید یا فرمان یک افزونه، مهارت یا قالب را در کادر پیام درج کنید." if connected else "ابزارهای برنامه در دسترس‌اند. برای دیدن فرمان‌های افزونه‌ها و مهارت‌های نصب‌شده، ابتدا به pi وصل شوید."))
        self.search = QLineEdit()
        self.search.setPlaceholderText("نام یا توضیح فرمان…")
        self.search.textChanged.connect(self.filter)
        layout.addWidget(self.search)
        self.items = QListWidget()
        self.items.itemDoubleClicked.connect(lambda _: self.accept_choice())
        layout.addWidget(self.items, 1)
        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        buttons.button(QDialogButtonBox.StandardButton.Ok).setText("انتخاب")
        buttons.button(QDialogButtonBox.StandardButton.Cancel).setText("بستن")
        buttons.accepted.connect(self.accept_choice)
        buttons.rejected.connect(self.reject)
        layout.addWidget(buttons)
        self.filter()

    def filter(self, text=""):
        self.items.clear()
        for entry in self.entries:
            if text.casefold().strip() not in (entry["title"] + " " + entry.get("description", "")).casefold():
                continue
            item = QListWidgetItem(entry["title"] + "\n" + entry.get("description", ""))
            item.setData(Qt.ItemDataRole.UserRole, entry)
            self.items.addItem(item)
        if self.items.count():
            self.items.setCurrentRow(0)

    def accept_choice(self):
        item = self.items.currentItem()
        if item:
            self.chosen = item.data(Qt.ItemDataRole.UserRole)
            self.accept()
