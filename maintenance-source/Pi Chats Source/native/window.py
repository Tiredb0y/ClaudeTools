from __future__ import annotations

import html
import json
import re
import time
import unicodedata
from datetime import datetime
from pathlib import Path

from PySide6.QtCore import Qt, QThread, QTimer, QSettings, QSize, Signal
from PySide6.QtGui import QColor, QFont, QIcon, QKeySequence, QPainter, QPalette, QPixmap, QShortcut, QTextOption
from PySide6.QtWidgets import (QApplication, QComboBox, QDialog, QDialogButtonBox, QFileDialog, QFormLayout, QFrame,
    QHBoxLayout, QInputDialog, QLabel, QLineEdit, QListWidget, QListWidgetItem, QMainWindow, QMessageBox,
    QPlainTextEdit, QPushButton, QProgressBar, QSlider, QSizePolicy, QSplitter, QTextBrowser, QTextEdit, QVBoxLayout, QWidget)

from core import Config, SessionIndex, app_directory, display_message, message_text, messages_from_entries, normalize_search, parse_session, read_json
from rpc import RpcClient
from features import WorkspaceFeatures

STYLE = """
QWidget { background:#0a0a0a; color:#e6e6e6; font-family:'Segoe UI Variable Text','Segoe UI',Tahoma; font-size:13px; }
QMainWindow { background:#0a0a0a; }
QLabel { background:transparent; }
QToolTip { background:#1a1a1a; color:#e6e6e6; border:1px solid #76b900; padding:4px 8px; }
QFrame#topbar { background:#000000; border:0; }
QFrame#accent { background:qlineargradient(x1:0,y1:0,x2:1,y2:0, stop:0 #76b900, stop:0.4 #2f4a00, stop:1 #0a0a0a); border:0; }
QLabel#logo { background:#76b900; color:#000000; border-radius:9px; font-family:Georgia; font-size:22px; font-weight:bold; }
QLabel#brand { font-size:16px; font-weight:700; color:#ffffff; }
QLabel#muted, QLabel#meta { color:#808080; font-size:11px; }
QLabel#status { color:#76b900; font-size:12px; }
QLabel#title { font-size:15px; font-weight:600; color:#ffffff; }
QLabel#path { color:#5f5f5f; font-size:10px; }
QLabel#banner { color:#ffb4b4; background:#1a1111; border:1px solid #442626; border-radius:8px; padding:8px 10px; }
QWidget#sidebar { background:#0e0e0e; }
QLineEdit, QPlainTextEdit, QTextEdit { background:#121212; color:#e6e6e6; border:1px solid #242424; border-radius:10px; padding:8px 10px; selection-background-color:#4c7a00; selection-color:#ffffff; }
QLineEdit:focus, QTextEdit:focus, QPlainTextEdit:focus { border:1px solid #76b900; }
QPushButton { background:#181818; color:#e6e6e6; border:1px solid #2a2a2a; border-radius:8px; padding:7px 14px; }
QPushButton:hover { background:#202020; border-color:#76b900; color:#ffffff; }
QPushButton:pressed { background:#262626; }
QPushButton:disabled { color:#555555; background:#121212; border-color:#1c1c1c; }
QPushButton#primary { background:#76b900; color:#000000; font-weight:700; border-color:#76b900; }
QPushButton#primary:hover { background:#8fd400; border-color:#8fd400; color:#000000; }
QPushButton#primary:disabled { background:#222f0d; color:#566e26; border-color:#222f0d; }
QPushButton#ghost { background:transparent; border:1px solid transparent; color:#a6a6a6; padding:6px 10px; font-size:12px; }
QPushButton#ghost:hover { background:#181818; color:#76b900; border-color:transparent; }
QPushButton#ghost:disabled { color:#444444; background:transparent; border-color:transparent; }
QPushButton#danger:hover { border-color:#c25b5b; color:#ff9a9a; }
QPushButton#send { background:#76b900; color:#000000; font-weight:700; border-color:#76b900; min-width:100px; padding:9px 14px; }
QPushButton#send:hover { background:#8fd400; border-color:#8fd400; }
QPushButton#send:disabled { background:#222f0d; color:#566e26; border-color:#222f0d; }
QPushButton#stop { color:#d0d0d0; background:#181818; border-color:#2a2a2a; min-width:100px; padding:7px 14px; }
QPushButton#stop:hover { border-color:#d0d0d0; }
QListWidget { background:#0e0e0e; border:0; outline:0; padding:2px; }
QListWidget::item { border:1px solid transparent; border-radius:10px; margin:2px 3px; padding:2px; }
QListWidget::item:selected { background:#171717; border:1px solid #76b900; }
QListWidget::item:hover { background:#141414; }
QWidget#card { background:transparent; }
QLabel#cardtitle { font-size:12px; font-weight:600; color:#f0f0f0; }
QLabel#cardsubtitle { font-size:10px; color:#6f6f6f; }
QTextBrowser { background:#0a0a0a; border:0; padding:6px 2px; selection-background-color:#4c7a00; }
QComboBox { background:#181818; border:1px solid #2a2a2a; border-radius:8px; padding:5px 10px; min-width:120px; max-width:230px; font-size:11px; }
QComboBox:hover { border-color:#76b900; }
QComboBox::drop-down { border:0; width:20px; }
QComboBox QAbstractItemView { background:#121212; color:#e6e6e6; border:1px solid #2a2a2a; selection-background-color:#76b900; selection-color:#000000; outline:0; }
QMenu { background:#121212; color:#e6e6e6; border:1px solid #2a2a2a; border-radius:8px; padding:4px; }
QMenu::item { padding:6px 22px; border-radius:5px; }
QMenu::item:selected { background:#76b900; color:#000000; }
QMenu::separator { height:1px; background:#242424; margin:4px 8px; }
QSplitter::handle { background:#161616; width:1px; }
QScrollBar:vertical { background:transparent; width:6px; margin:0; }
QScrollBar::handle:vertical { background:#2a2a2a; border-radius:3px; min-height:28px; }
QScrollBar::handle:vertical:hover { background:#76b900; }
QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical { height:0; }
QScrollBar::add-page:vertical, QScrollBar::sub-page:vertical { background:transparent; }
QScrollBar:horizontal { background:transparent; height:6px; margin:0; }
QScrollBar::handle:horizontal { background:#2a2a2a; border-radius:3px; min-width:28px; }
QScrollBar::handle:horizontal:hover { background:#76b900; }
QScrollBar::add-line:horizontal, QScrollBar::sub-line:horizontal { width:0; }
QDialog { background:#0e0e0e; }
QMessageBox { background:#0e0e0e; }
QCheckBox, QRadioButton { spacing:8px; }
QCheckBox::indicator { width:16px; height:16px; border:1px solid #444444; border-radius:4px; background:#121212; }
QCheckBox::indicator:checked { background:#76b900; border-color:#76b900; }
QRadioButton::indicator { width:16px; height:16px; border:1px solid #444444; border-radius:9px; background:#121212; }
QRadioButton::indicator:checked { background:#76b900; border-color:#76b900; }
QGroupBox { border:1px solid #242424; border-radius:8px; margin-top:10px; padding-top:10px; }
QSlider::groove:horizontal { height:4px; background:#2a2a2a; border-radius:2px; }
QSlider::sub-page:horizontal { background:#76b900; border-radius:2px; }
QSlider::handle:horizontal { background:#76b900; width:14px; margin:-5px 0; border-radius:7px; }
QSlider::handle:horizontal:disabled { background:#444444; }
QProgressBar { background:#202020; border:0; border-radius:3px; max-height:6px; }
QProgressBar::chunk { background:#76b900; border-radius:3px; }
QTabWidget::pane { border:1px solid #242424; padding:12px; }
QTabBar::tab { background:#121212; color:#a6a6a6; padding:9px 18px; border-bottom:2px solid transparent; }
QTabBar::tab:selected { background:#181818; color:#ffffff; border-bottom:2px solid #76b900; }
QTabBar::tab:hover { color:#76b900; }
"""


def apply_theme(app):
    """Dark NVIDIA-like base so every native widget matches the stylesheet."""
    app.setStyle("Fusion")
    palette = QPalette()
    roles = {QPalette.ColorRole.Window: "#0a0a0a", QPalette.ColorRole.WindowText: "#e6e6e6", QPalette.ColorRole.Base: "#121212",
             QPalette.ColorRole.AlternateBase: "#161616", QPalette.ColorRole.Text: "#e6e6e6", QPalette.ColorRole.Button: "#181818",
             QPalette.ColorRole.ButtonText: "#e6e6e6", QPalette.ColorRole.Highlight: "#76b900", QPalette.ColorRole.HighlightedText: "#000000",
             QPalette.ColorRole.ToolTipBase: "#1a1a1a", QPalette.ColorRole.ToolTipText: "#e6e6e6", QPalette.ColorRole.PlaceholderText: "#666666",
             QPalette.ColorRole.Link: "#76b900", QPalette.ColorRole.BrightText: "#ffffff"}
    for role, color in roles.items():
        palette.setColor(role, QColor(color))
    for role in (QPalette.ColorRole.WindowText, QPalette.ColorRole.Text, QPalette.ColorRole.ButtonText):
        palette.setColor(QPalette.ColorGroup.Disabled, role, QColor("#555555"))
    app.setPalette(palette)


def label(text="", name=""):
    widget = QLabel(text)
    widget.setTextFormat(Qt.TextFormat.PlainText)
    if name:
        widget.setObjectName(name)
    return widget


def app_icon():
    pixmap = QPixmap(256, 256)
    pixmap.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pixmap)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    painter.setBrush(QColor("#76b900"))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.drawRoundedRect(8, 8, 240, 240, 58, 58)
    painter.setPen(QColor("#000000"))
    painter.setFont(QFont("Georgia", 164, QFont.Weight.Bold))
    painter.drawText(pixmap.rect().adjusted(0, -25, 0, 0), Qt.AlignmentFlag.AlignCenter, "π")
    painter.end()
    return QIcon(pixmap)


class IndexThread(QThread):
    result = Signal(list, int)
    failed = Signal(str)

    def __init__(self, index, root, parent=None):
        super().__init__(parent)
        self.index, self.root = index, root

    def run(self):
        try:
            sessions, errors = self.index.scan(self.root)
            self.result.emit(sessions, errors)
        except Exception as error:
            self.failed.emit(str(error))


class Composer(QTextEdit):
    submitted = Signal()

    def keyPressEvent(self, event):
        is_enter = event.key() in (Qt.Key.Key_Return, Qt.Key.Key_Enter)
        shortcut = bool(event.modifiers() & Qt.KeyboardModifier.ControlModifier)
        plain_enter = getattr(self, "enter_sends", False) and not event.modifiers() & (Qt.KeyboardModifier.ShiftModifier | Qt.KeyboardModifier.AltModifier)
        if is_enter and (shortcut or plain_enter):
            self.submitted.emit()
            return
        super().keyPressEvent(event)


class SettingsDialog(QDialog):
    def __init__(self, config, parent=None):
        super().__init__(parent)
        self.setWindowTitle("تنظیم اتصال به pi")
        self.resize(650, 265)
        layout = QVBoxLayout(self)
        layout.addWidget(label("تنظیمات حساب و مدل از نصب فعلی pi خوانده می‌شوند.", "muted"))
        form = QFormLayout()
        self.fields = {}
        for key, title, value, is_file in [("agentDir", "پوشهٔ agent", str(config.agent_dir), False),
                                         ("sessionDir", "پوشهٔ گفت‌وگوها", str(config.session_dir), False),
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
            form.addRow(title, row)
        layout.addLayout(form)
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

    def values(self):
        return {key: field.text().strip() for key, field in self.fields.items()}


class MainWindow(WorkspaceFeatures, QMainWindow):
    def __init__(self, config=None, auto_scan=True):
        super().__init__()
        self.config = config or Config.load()
        self.preferences = QSettings("PiChats", "Desktop")
        self.init_features()
        self.index = SessionIndex()
        self.sessions = []
        self.selected = None
        self.messages = []
        self.drafts = dict(self.saved_drafts)
        self.rpc = None
        self.ready = False
        self.busy = False
        self.pending_text = None
        self.prompt_id = None
        self.prompt_text = None
        self.active_assistant = None
        self.active_user = None
        self.blocks = {}
        self.initialized = set()
        self.scanner = None
        self._refresh_pending = False
        self._refresh_on_state = False
        self.dialogs = {}
        self._closing = False
        self.installation_dialog = None
        self._render_scheduled = False
        self.connected_model = None
        self.setWindowTitle("Pi Chats — گفت‌وگو با pi")
        self.setWindowIcon(app_icon())
        self.resize(1180, 780)
        self.setMinimumSize(900, 600)
        self.setStyleSheet(STYLE)
        self._build_ui()
        self.apply_appearance()
        self.update_feature_controls()
        geometry = self.preferences.value("geometry")
        if geometry:
            self.restoreGeometry(geometry)
        self.startup_timer = QTimer(self)
        self.startup_timer.setSingleShot(True)
        self.startup_timer.setInterval(45000)
        self.startup_timer.timeout.connect(self.startup_timeout)
        if auto_scan:
            QTimer.singleShot(0, self.refresh)

    def _build_ui(self):
        central = QWidget()
        self.setCentralWidget(central)
        outer = QVBoxLayout(central)
        outer.setContentsMargins(0, 0, 0, 0)
        outer.setSpacing(0)
        top = QFrame()
        top.setObjectName("topbar")
        top.setFixedHeight(56)
        header = QHBoxLayout(top)
        header.setContentsMargins(18, 8, 18, 8)
        header.setSpacing(8)
        logo = label("π", "logo")
        logo.setFixedSize(34, 34)
        logo.setAlignment(Qt.AlignmentFlag.AlignCenter)
        header.addWidget(logo)
        header.addWidget(label("Pi Chats", "brand"))
        header.addStretch()
        self.new_button = QPushButton("گفت‌وگوی جدید +")
        self.new_button.setObjectName("primary")
        self.new_button.setToolTip("گفت‌وگوی جدید در همان پوشهٔ قبلی (Ctrl+N)\nانتخاب پوشهٔ دیگر: Ctrl+Shift+N")
        self.new_button.clicked.connect(self.new_chat)
        header.addWidget(self.new_button)
        self.refresh_button = QPushButton("تازه‌سازی")
        self.refresh_button.setObjectName("ghost")
        self.refresh_button.clicked.connect(self.refresh)
        header.addWidget(self.refresh_button)
        self.settings_button = QPushButton("تنظیمات")
        self.settings_button.setObjectName("ghost")
        self.settings_button.clicked.connect(self.settings)
        header.addWidget(self.settings_button)
        self.install_button = QPushButton("مدیریت pi")
        self.install_button.setObjectName("ghost")
        self.install_button.setToolTip("نصب، وضعیت نسخه، به‌روزرسانی و حذف pi")
        self.install_button.clicked.connect(self.open_installation_manager)
        header.addWidget(self.install_button)
        outer.addWidget(top)
        accent = QFrame()
        accent.setObjectName("accent")
        accent.setFixedHeight(2)
        outer.addWidget(accent)
        splitter = QSplitter(Qt.Orientation.Horizontal)
        self.splitter = splitter
        splitter.setHandleWidth(1)
        sidebar = QWidget()
        sidebar.setObjectName("sidebar")
        sidebar.setMinimumWidth(270)
        sidebar.setMaximumWidth(420)
        side = QVBoxLayout(sidebar)
        side.setContentsMargins(12, 14, 12, 10)
        side.setSpacing(8)
        self.search = QLineEdit()
        self.search.setPlaceholderText("جست‌وجو در گفت‌وگوها…")
        self.search.setToolTip("جست‌وجو در عنوان، مسیر پروژه و متن پیام‌ها (Ctrl+K)")
        self.search.textChanged.connect(self.filter_list)
        side.addWidget(self.search)
        self.count_label = label("در حال خواندن گفت‌وگوها…", "muted")
        side.addWidget(self.count_label)
        self.list_widget = QListWidget()
        self.list_widget.setSpacing(0)
        self.list_widget.currentItemChanged.connect(self.select_item)
        self.list_widget.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.list_widget.setContextMenuPolicy(Qt.ContextMenuPolicy.CustomContextMenu)
        self.list_widget.customContextMenuRequested.connect(self.session_context_menu)
        side.addWidget(self.list_widget, 1)
        self.restore_button = QPushButton("بازیابی حذف‌شده‌ها")
        self.restore_button.setObjectName("ghost")
        self.restore_button.clicked.connect(self.restore_deleted)
        side.addWidget(self.restore_button)
        self.storage_label = label(str(self.config.session_dir), "path")
        self.storage_label.setLayoutDirection(Qt.LayoutDirection.LeftToRight)
        self.storage_label.setWordWrap(True)
        self.restore_button.setToolTip("پوشهٔ گفت‌وگوها:\n" + str(self.config.session_dir))
        self.storage_label.hide()
        side.addWidget(self.storage_label)
        splitter.addWidget(sidebar)
        chat = QWidget()
        body = QVBoxLayout(chat)
        body.setContentsMargins(24, 16, 24, 14)
        body.setSpacing(8)
        title_row = QHBoxLayout()
        title_row.setSpacing(4)
        self.title_label = label("از کجا ادامه بدهیم؟", "title")
        self.title_label.setWordWrap(True)
        self.title_label.setMaximumHeight(48)
        title_row.addWidget(self.title_label, 1)
        self.rename_button = QPushButton("تغییر عنوان")
        self.rename_button.setObjectName("ghost")
        self.rename_button.clicked.connect(self.rename_conversation)
        title_row.addWidget(self.rename_button)
        self.pin_button = QPushButton("سنجاق")
        self.pin_button.setObjectName("ghost")
        self.pin_button.clicked.connect(self.toggle_pin)
        title_row.addWidget(self.pin_button)
        self.delete_button = QPushButton("حذف")
        self.delete_button.setObjectName("ghost")
        self.delete_button.clicked.connect(self.delete_conversation)
        title_row.addWidget(self.delete_button)
        self.commands_button = QPushButton("ابزارها")
        self.commands_button.setObjectName("ghost")
        self.commands_button.setToolTip("ابزارها و فرمان‌ها (Ctrl+Shift+P)")
        self.commands_button.clicked.connect(self.show_commands)
        title_row.addWidget(self.commands_button)
        body.addLayout(title_row)
        self.path_label = label("یک گفت‌وگو را از فهرست انتخاب کن یا گفت‌وگوی جدید بساز.", "path")
        self.path_label.setWordWrap(True)
        body.addWidget(self.path_label)
        connection_row = QHBoxLayout()
        connection_row.setSpacing(10)
        self.status_label = label("آمادهٔ انتخاب گفت‌وگو", "status")
        self.status_label.setMinimumWidth(0)
        self.status_label.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        connection_row.addWidget(self.status_label, 1)
        self.models = QComboBox()
        self.models.setLayoutDirection(Qt.LayoutDirection.LeftToRight)
        self.models.addItem("مدل فعلی pi", None)
        self.models.setEnabled(False)
        self.models.activated.connect(self.change_model)
        connection_row.addWidget(self.models)
        connection_row.addWidget(label("فکرکردن", "muted"))
        self.thinking_slider = QSlider(Qt.Orientation.Horizontal)
        self.thinking_slider.setLayoutDirection(Qt.LayoutDirection.LeftToRight)
        self.thinking_slider.setFixedWidth(110)
        self.thinking_slider.setRange(0, 0)
        self.thinking_slider.setTickPosition(QSlider.TickPosition.NoTicks)
        self.thinking_slider.setEnabled(False)
        self.thinking_slider.valueChanged.connect(self.thinking_changed)
        connection_row.addWidget(self.thinking_slider)
        self.thinking_label = label("پس از اتصال", "muted")
        self.thinking_label.setMinimumWidth(70)
        connection_row.addWidget(self.thinking_label)
        self.reload_button = QPushButton("اتصال به pi")
        self.reload_button.clicked.connect(self.reload_pi)
        connection_row.addWidget(self.reload_button)
        body.addLayout(connection_row)
        self.banner = label("", "banner")
        self.banner.setWordWrap(True)
        self.banner.hide()
        body.addWidget(self.banner)
        self.transcript = QTextBrowser()
        self.transcript.setOpenLinks(False)
        self.transcript.setOpenExternalLinks(False)
        self.transcript.anchorClicked.connect(self.transcript_link)
        self.transcript.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        option = self.transcript.document().defaultTextOption()
        option.setWrapMode(QTextOption.WrapMode.WrapAtWordBoundaryOrAnywhere)
        self.transcript.document().setDefaultTextOption(option)
        body.addWidget(self.transcript, 1)
        self.find_row = QWidget()
        find_layout = QHBoxLayout(self.find_row)
        find_layout.setContentsMargins(0, 0, 0, 0)
        self.find_input = QLineEdit()
        self.find_input.setPlaceholderText("جست‌وجو در پیام‌های همین مکالمه…")
        self.find_input.returnPressed.connect(self.find_next)
        find_layout.addWidget(self.find_input, 1)
        next_match = QPushButton("بعدی")
        next_match.clicked.connect(self.find_next)
        find_layout.addWidget(next_match)
        close_find = QPushButton("×")
        close_find.setObjectName("ghost")
        close_find.clicked.connect(self.find_row.hide)
        find_layout.addWidget(close_find)
        self.find_row.hide()
        body.addWidget(self.find_row)
        self.log_button = QPushButton("نمایش فعالیت pi")
        self.log_button.setObjectName("ghost")
        self.log_button.setMaximumWidth(165)
        self.log_button.clicked.connect(self.toggle_log)
        usage_row = QHBoxLayout()
        usage_row.addWidget(self.log_button)
        usage_row.addStretch()
        self.usage_label = label("", "muted")
        usage_row.addWidget(self.usage_label)
        self.context_bar = QProgressBar()
        self.context_bar.setRange(0, 100)
        self.context_bar.setFixedWidth(85)
        self.context_bar.setTextVisible(False)
        self.context_bar.hide()
        usage_row.addWidget(self.context_bar)
        body.addLayout(usage_row)
        self.log_view = QPlainTextEdit()
        self.log_view.setReadOnly(True)
        self.log_view.setLayoutDirection(Qt.LayoutDirection.LeftToRight)
        self.log_view.setMaximumBlockCount(1000)
        self.log_view.setMaximumHeight(150)
        self.log_view.hide()
        body.addWidget(self.log_view)
        compose_row = QHBoxLayout()
        compose_row.setSpacing(10)
        self.composer = Composer()
        self.composer.setAcceptRichText(False)
        self.composer.setPlaceholderText("پیامت را اینجا بنویس…\nCtrl+Enter برای ارسال؛ Enter برای خط جدید")
        self.composer.setFixedHeight(80)
        self.composer.setEnabled(False)
        self.composer.submitted.connect(self.send_message)
        self.composer.textChanged.connect(self.draft_timer.start)
        compose_row.addWidget(self.composer, 1)
        controls = QVBoxLayout()
        controls.setSpacing(6)
        self.send_button = QPushButton("ارسال پیام  ←")
        self.send_button.setObjectName("send")
        self.send_button.setEnabled(False)
        self.send_button.clicked.connect(self.send_message)
        controls.addWidget(self.send_button)
        self.stop_button = QPushButton("توقف پاسخ")
        self.stop_button.setObjectName("stop")
        self.stop_button.setEnabled(False)
        self.stop_button.clicked.connect(self.abort)
        controls.addWidget(self.stop_button)
        compose_row.addLayout(controls)
        body.addLayout(compose_row)
        splitter.addWidget(chat)
        splitter.setSizes([320, 940])
        splitter.setStretchFactor(1, 1)
        outer.addWidget(splitter, 1)
        QShortcut(QKeySequence("Ctrl+K"), self, activated=self.search.setFocus)
        QShortcut(QKeySequence("Ctrl+F"), self, activated=self.show_find)
        QShortcut(QKeySequence("Ctrl+R"), self, activated=self.reload_pi)
        QShortcut(QKeySequence("Ctrl+Shift+P"), self, activated=self.show_commands)
        QShortcut(QKeySequence("F2"), self, activated=self.rename_conversation)
        QShortcut(QKeySequence("F5"), self, activated=self.refresh)
        QShortcut(QKeySequence("Ctrl+N"), self, activated=self.new_chat)
        QShortcut(QKeySequence("Ctrl+Shift+N"), self, activated=self.new_chat_choose)
        self.render()

    def log(self, text):
        stamp = datetime.now().strftime("%H:%M:%S")
        self.log_view.appendPlainText(f"[{stamp}] {str(text)[:12000]}")

    def show_error(self, text):
        self.banner.setText(str(text))
        self.banner.show()
        self.log(text)

    def set_busy(self, busy):
        self.busy = busy
        self.send_button.setEnabled(self.selected is not None and not busy)
        self.stop_button.setEnabled(busy and self.rpc is not None)
        self.new_button.setEnabled(not busy)
        self.settings_button.setEnabled(not busy)
        self.install_button.setEnabled(not busy)
        self.list_widget.setEnabled(not busy)
        self.models.setEnabled(self.ready and not busy and self.models.count() > 0)
        self.send_button.setText("در حال پاسخ…" if busy else "ارسال پیام  ←")
        self.update_feature_controls()

    def refresh(self):
        if self.scanner and self.scanner.isRunning():
            self._refresh_pending = True
            return
        self.refresh_button.setEnabled(False)
        self.scanner = IndexThread(self.index, self.config.session_dir, self)
        self.scanner.result.connect(self.index_ready)
        self.scanner.failed.connect(self.show_error)
        self.scanner.finished.connect(self.scan_finished)
        self.scanner.start()

    def scan_finished(self):
        self.refresh_button.setEnabled(True)
        if self._refresh_pending and not self._closing:
            self._refresh_pending = False
            QTimer.singleShot(0, self.refresh)

    def index_ready(self, sessions, errors):
        self.sessions = sessions
        if self.selected and self.selected.get("file"):
            current = str(Path(self.selected["file"]).resolve()).casefold()
            match = next((s for s in sessions if str(Path(s["file"]).resolve()).casefold() == current), None)
            if match:
                old_key = self.selected["key"]
                self.selected.update({key: match[key] for key in ("key", "title", "updated", "count")})
                if old_key != self.selected["key"] and old_key in self.drafts:
                    self.drafts[self.selected["key"]] = self.drafts.pop(old_key)
                self.title_label.setText(match["title"][:160])
        self.filter_list()
        if errors:
            self.show_error(f"خواندن {errors} فایل یا پوشه ناموفق بود؛ بقیهٔ گفت‌وگوها نمایش داده شدند.")

    def filter_list(self, _text=None):
        terms = normalize_search(self.search.text()).split()
        sessions = sorted((s for s in self.sessions if all(t in s["search"] for t in terms)), key=lambda s: (s["key"] not in self.pinned, -s["updated"]))
        self.count_label.setText(f"{len(sessions)} گفت‌وگو" + (f" از {len(self.sessions)}" if terms else " · جدیدترین‌ها"))
        key = self.selected.get("key") if self.selected else None
        self.list_widget.blockSignals(True)
        self.list_widget.clear()
        for session in sessions:
            item = QListWidgetItem()
            item.setData(Qt.ItemDataRole.UserRole, session)
            item.setSizeHint(QSize(260, 66))
            self.list_widget.addItem(item)
            card = QWidget()
            card.setObjectName("card")
            layout = QVBoxLayout(card)
            layout.setContentsMargins(10, 5, 10, 5)
            layout.setSpacing(3)
            title = label(("★ " if session["key"] in self.pinned else "") + session["title"][:100], "cardtitle")
            title.setWordWrap(True)
            title.setMaximumHeight(34)
            title.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
            layout.addWidget(title)
            folder = re.split(r"[\\/]", session["cwd"].rstrip("/\\"))[-1]
            date = datetime.fromtimestamp(session["updated"]).strftime("%Y/%m/%d")
            sub = label(f"{folder[:28]}  ·  {date}", "cardsubtitle")
            sub.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
            layout.addWidget(sub)
            card.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
            self.list_widget.setItemWidget(item, card)
            item.setToolTip(session["title"] + "\n" + session["cwd"])
            if session["key"] == key:
                self.list_widget.setCurrentItem(item)
        self.list_widget.blockSignals(False)

    def select_item(self, item, previous=None):
        if not item or self.busy:
            return
        session = item.data(Qt.ItemDataRole.UserRole)
        if self.selected and self.selected.get("key") == session["key"]:
            return
        self.select_session(session)

    def select_session(self, session):
        if self.busy:
            return
        if self.selected:
            self.drafts[self.selected["key"]] = self.composer.toPlainText()
        self.persist_draft()
        self.pending_action = None
        self.active_action = None
        self.disconnect_pi()
        self.selected = dict(session)
        self.messages = []
        self.banner.hide()
        try:
            loaded = parse_session(Path(session["file"]), include_messages=True) if session.get("file") else None
            if loaded:
                self.messages = loaded["messages"]
                if loaded["invalid"]:
                    self.show_error("بخشی از فایل ناقص است؛ پیام‌های خواندنی نمایش داده شدند.")
        except (OSError, ValueError) as error:
            self.show_error(str(error))
        self.title_label.setText(session["title"][:160])
        self.path_label.setText(session["cwd"])
        self.composer.setPlainText(self.drafts.get(session["key"], ""))
        self.composer.setEnabled(True)
        self.composer.setFocus()
        self.status_label.setText("آمادهٔ اتصال · با ارسال پیام به pi وصل می‌شود")
        self.set_busy(False)
        self.render(scroll_bottom=False)

    def default_project_folder(self):
        """Folder for a new chat: current chat's project, last used, or newest saved chat's project."""
        candidates = [self.selected.get("cwd") if self.selected else None, self.preferences.value("lastFolder", ""),
                      self.sessions[0]["cwd"] if self.sessions else None]
        return next((c for c in candidates if c and Path(c).is_dir()), None)

    def saved_session_dir(self, folder):
        """Directory that already holds earlier chats of this project, so the new one is saved beside them."""
        def norm(path):
            return str(path).replace("/", "\\").rstrip("\\").casefold()
        root = Path(self.config.session_dir).resolve()
        for session in self.sessions:
            if session.get("file") and norm(session["cwd"]) == norm(folder):
                parent = Path(session["file"]).resolve().parent
                if parent.is_dir() and parent.is_relative_to(root):
                    return str(parent)
        return None

    def new_chat_choose(self):
        folder = QFileDialog.getExistingDirectory(self, "پوشهٔ پروژه برای گفت‌وگوی جدید", self.default_project_folder() or str(Path.home()))
        if folder:
            self.new_chat(folder)

    def new_chat(self, folder=None):
        if self.busy:
            return
        if not isinstance(folder, str):
            folder = self.default_project_folder()
            if not folder:  # first ever chat: ask once
                folder = QFileDialog.getExistingDirectory(self, "پوشهٔ پروژه برای گفت‌وگوی جدید", str(Path.home()))
        if not folder:
            return
        self.preferences.setValue("lastFolder", folder)
        self.select_session({"key": "new-" + str(time.time_ns()), "file": None, "cwd": folder, "title": "گفت‌وگوی جدید", "dir": self.saved_session_dir(folder)})
        self.status_label.setText("گفت‌وگوی جدید در پوشهٔ " + folder)
        self.list_widget.blockSignals(True)
        self.list_widget.clearSelection()
        self.list_widget.blockSignals(False)

    def disconnect_pi(self):
        self.startup_timer.stop()
        client, self.rpc = self.rpc, None
        self.ready = False
        self.connected_model = None
        self.models.blockSignals(True)
        self.models.clear()
        self.models.addItem("مدل فعلی pi", None)
        self.models.blockSignals(False)
        self.models.setEnabled(False)
        self.reset_feature_connection()
        if client:
            client.close()
            client.deleteLater()

    def connect_pi(self):
        if not self.selected:
            return
        command = self.config.command(self.selected)
        cwd = self.selected["cwd"]
        if not Path(cwd).is_dir():
            raise FileNotFoundError("پوشهٔ پروژهٔ این گفت‌وگو وجود ندارد. آن را بازیابی کنید یا یک گفت‌وگوی جدید با پوشهٔ درست بسازید.")
        client = RpcClient(self)
        self.rpc = client
        self.initialized = set()
        client.record.connect(lambda record, c=client: self.on_record(record) if self.rpc is c else None)
        client.diagnostic.connect(lambda text, c=client: self.log(text) if self.rpc is c else None)
        client.failed.connect(lambda text, c=client: self.connection_failed(text) if self.rpc is c else None)
        client.exited.connect(lambda code, c=client: self.connection_failed(f"ارتباط با pi بسته شد (کد {code}). برای اتصال دوباره پیام را ارسال کنید.") if self.rpc is c else None)
        client.started.connect(lambda c=client: self.process_started() if self.rpc is c else None)
        self.status_label.setText("در حال اجرای pi…")
        self.log("Starting pi --mode rpc; project: " + cwd)
        client.start(command, cwd)
        self.startup_timer.start()
        self.set_busy(True)

    def process_started(self):
        self.rpc.send_record({"type": "get_state", "id": "init-state"})
        self.rpc.send_record({"type": "get_entries", "id": "init-entries"})
        self.rpc.send("get_available_models")
        self.rpc.send("get_available_thinking_levels")
        self.rpc.send("get_commands")

    def startup_timeout(self):
        self.connection_failed("اتصال به pi طول کشید. جزئیات را در «فعالیت pi» ببینید و مسیر نصب را بررسی کنید.")
        self.disconnect_pi()

    def connection_failed(self, text):
        if self._closing:
            return
        self.startup_timer.stop()
        self.ready = False
        restore = self.pending_text or self.prompt_text
        if restore and not self.composer.toPlainText().strip():
            self.composer.setPlainText(restore)
        self.pending_text = None
        self.prompt_text = None
        self.pending_action = None
        self.active_action = None
        self.status_label.setText("ارتباط برقرار نیست")
        self.set_busy(False)
        self.show_error(text)

    def send_message(self):
        if self.busy or not self.selected:
            return
        text = self.composer.toPlainText().strip()
        if not text:
            return
        self.banner.hide()
        if self.handle_local_command(text):
            return
        self.pending_text = text
        self.composer.clear()
        self.set_busy(True)
        try:
            if self.ready and self.rpc and self.rpc.running:
                self.thinking_timer.stop()
                desired = self.supported_thinking[self.thinking_slider.value()] if self.supported_thinking else self.current_thinking
                if desired != self.current_thinking:
                    self.pending_action = ("set_thinking_level", {"level": desired})
                    self.dispatch_action()
                else:
                    self.submit_pending()
            else:
                self.disconnect_pi()
                self.connect_pi()
        except Exception as error:
            self.connection_failed(str(error))

    def submit_pending(self):
        if not self.pending_text or not self.rpc or not self.ready:
            return
        text, self.pending_text = self.pending_text, None
        command_name = text.split()[0][1:] if text.startswith("/") else ""
        # Text such as "/usr/bin/tool failed" is a normal message, not a pi command.
        if re.fullmatch(r"[A-Za-z0-9_:.\-]+", command_name) and command_name not in {c.get("name") for c in self.pi_commands}:
            self.composer.setPlainText(text)
            self.set_busy(False)
            self.show_error("این فرمان در pi متصل‌شده در دسترس نیست؛ از «ابزارها و فرمان‌ها» انتخاب کنید.")
            return
        self.prompt_text = text
        self.prompt_id = self.rpc.send("prompt", message=text)
        self.messages.append({"role": "user", "text": text, "optimistic": True})
        self.active_user = len(self.messages) - 1
        self.active_assistant = None
        self.status_label.setText("pi در حال پاسخ‌دادن است…")
        self.set_busy(True)
        self.render()

    def update_state(self, data):
        self.runtime_state.update(data)
        self.current_thinking = data.get("thinkingLevel", self.current_thinking)
        self.sync_thinking_ui()
        if self.selected and data.get("sessionFile") and Path(data["sessionFile"]).is_file():
            self.selected["file"] = data["sessionFile"]
        model = data.get("model") or {}
        self.connected_model = (model.get("provider"), model.get("id"))
        if data.get("sessionName"):
            self.title_label.setText(data["sessionName"])
        self.update_model_selection()
        if not self.busy:
            self.status_label.setText("متصل به pi" + (" · " + model.get("id", "") if model else ""))
        if self._refresh_on_state:
            self._refresh_on_state = False
            self.refresh()

    def update_model_selection(self):
        for i in range(self.models.count()):
            model = self.models.itemData(i)
            if model and (model.get("provider"), model.get("id")) == self.connected_model:
                self.models.setCurrentIndex(i)
                return

    def on_record(self, record):
        kind = record.get("type")
        if kind == "response":
            self.on_response(record)
        elif kind == "agent_start":
            self.set_busy(True)
            self.status_label.setText("pi در حال پاسخ‌دادن است…")
        elif kind == "message_start":
            self.start_message(record.get("message", {}))
        elif kind == "message_update":
            event = record.get("assistantMessageEvent", {})
            index = event.get("contentIndex", 0)
            update = event.get("type")
            if update in ("text_delta", "text_end"):
                if self.active_assistant is None:
                    self.start_message({"role": "assistant", "content": []})
                if update == "text_end":
                    self.blocks[index] = event.get("content", "")
                else:
                    self.blocks[index] = self.blocks.get(index, "") + event.get("delta", "")
                self.messages[self.active_assistant]["text"] = "\n".join(self.blocks[k] for k in sorted(self.blocks))
                self.schedule_render()
            elif update in ("thinking_start", "thinking_delta"):
                self.status_label.setText("pi در حال فکرکردن است…")
        elif kind == "message_end":
            self.end_message(record.get("message", {}))
        elif kind == "tool_execution_start":
            self.status_label.setText("اجرای ابزار: " + str(record.get("toolName", "")))
            self.log("Tool: " + str(record.get("toolName", "")) + "\n" + json.dumps(record.get("args", {}), ensure_ascii=False))
        elif kind == "tool_execution_end":
            self.log(("Tool error: " if record.get("isError") else "Tool complete: ") + str(record.get("toolName", "")) + "\n" + message_text(record.get("result", {}).get("content"))[:10000])
        elif kind == "agent_settled":
            self.prompt_text = None
            self.prompt_id = None
            self.active_assistant = None
            self.set_busy(False)
            self.status_label.setText("پاسخ متوقف شد" if record.get("aborted") else "متصل به pi · آمادهٔ پیام بعدی")
            self.render()
            if self.rpc and self.rpc.running:
                self.rpc.send("get_state")
                self.rpc.send("get_session_stats")
            self.refresh()
        elif kind == "thinking_level_changed":
            self.current_thinking = record.get("level", self.current_thinking)
            self.sync_thinking_ui()
        elif kind == "compaction_start":
            self.status_label.setText("pi در حال خلاصه‌سازی سابقه است…")
        elif kind == "auto_retry_start":
            self.status_label.setText("ارتباط با مدل قطع شد؛ pi دوباره تلاش می‌کند…")
            self.log(record.get("errorMessage", "Retry"))
        elif kind == "auto_retry_end" and not record.get("success"):
            self.show_error(record.get("finalError", "تلاش دوباره ناموفق بود."))
        elif kind == "extension_ui_request":
            self.extension_ui(record)
        elif kind == "extension_error":
            self.show_error(str(record.get("error", "خطای افزونه")))
        elif kind == "session_info_changed" and record.get("name"):
            self.title_label.setText(record["name"])

    def on_response(self, record):
        if self.handle_feature_response(record):
            self.finish_connection()
            return
        command, request_id = record.get("command"), record.get("id")
        data = record.get("data") or {}
        if not record.get("success"):
            if command == "prompt" and request_id == self.prompt_id:
                self.messages = [m for m in self.messages if not m.get("optimistic")]
                if not self.composer.toPlainText().strip() and self.prompt_text:
                    self.composer.setPlainText(self.prompt_text)
                self.prompt_text = None
                self.prompt_id = None
                self.set_busy(False)
                self.status_label.setText("پیام ارسال نشد")
                self.render()
            self.show_error(str(record.get("error", "درخواست از pi ناموفق بود.")))
            if request_id in ("init-state", "init-entries"):
                self.connection_failed(record.get("error", "خواندن جلسه ناموفق بود."))
                self.disconnect_pi()
            return
        if command == "get_state":
            self.update_state(data)
            if request_id == "init-state":
                self.initialized.add("state")
        elif command == "get_entries" and request_id == "init-entries":
            self.messages = messages_from_entries(data.get("entries", []), data.get("leafId"))
            self.initialized.add("entries")
            self.render()
        elif command == "get_available_models":
            self.models.clear()
            for model in data.get("models", []):
                self.models.addItem(f"{model.get('provider', '')} / {model.get('id', '')}", model)
            self.update_model_selection()
            self.models.setEnabled(self.ready and not self.busy and self.models.count() > 0)
        elif command == "set_model":
            self.connected_model = (data.get("provider"), data.get("id"))
            self.update_model_selection()
            self.status_label.setText("مدل تغییر کرد: " + str(data.get("id", "")))
            self.rpc.send("get_state")
            self.rpc.send("get_available_thinking_levels")
            self.rpc.send("get_session_stats")
        elif command == "prompt" and request_id == self.prompt_id and data.get("disposition") == "handled":
            self.messages = [m for m in self.messages if not m.get("optimistic")]
            self.prompt_text = None
            self.prompt_id = None
            self.set_busy(False)
            self.render()
            self.status_label.setText("فرمان اجرا شد")
            self.rpc.send("get_state")
        elif command == "abort":
            self.set_busy(False)
            self.status_label.setText("پاسخ متوقف شد")
        self.finish_connection()

    def start_message(self, message):
        role = message.get("role")
        if role == "user":
            text = message_text(message.get("content"))
            optimistic = next((i for i in range(len(self.messages) - 1, -1, -1) if self.messages[i].get("optimistic")), None)
            if optimistic is not None:
                self.active_user = optimistic
                self.messages[optimistic].update({"text": text, "optimistic": False})
            else:
                self.messages.append({"role": "user", "text": text})
                self.active_user = len(self.messages) - 1
            self.schedule_render()
        elif role == "assistant":
            self.blocks = {}
            self.messages.append({"role": "assistant", "text": message_text(message.get("content")), "model": message.get("model", "")})
            self.active_assistant = len(self.messages) - 1
            self.schedule_render()

    def end_message(self, message):
        role = message.get("role")
        target = self.active_assistant if role == "assistant" else self.active_user if role == "user" else None
        display = display_message(message)
        if target is not None and target < len(self.messages):
            self.messages[target] = display or {"role": role, "text": ""}
            if role == "assistant":
                self.active_assistant = None
        elif display:
            self.messages.append(display)
        if message.get("errorMessage"):
            self.show_error(str(message["errorMessage"]))
        self.schedule_render()

    def abort(self):
        if not self.rpc:
            return
        try:
            if not self.ready:
                text = self.pending_text
                self.disconnect_pi()
                self.connection_failed("اتصال لغو شد. متن پیام را دوباره ارسال کنید.")
                if text and not self.composer.toPlainText():
                    self.composer.setPlainText(text)
                return
            self.pending_text = None
            self.rpc.send("clear_queue")
            self.rpc.send("abort")
            self.stop_button.setEnabled(False)
            self.status_label.setText("در حال متوقف‌کردن پاسخ…")
        except RuntimeError as error:
            self.connection_failed(str(error))

    def change_model(self, index):
        if self.ready and self.rpc and not self.busy:
            model = self.models.itemData(index)
            if model:
                self.rpc.send("set_model", provider=model["provider"], modelId=model["id"])

    def schedule_render(self):
        if not self._render_scheduled:
            self._render_scheduled = True
            QTimer.singleShot(120, self.render)

    def render(self, scroll_bottom=True):
        self._render_scheduled = False
        scroll = self.transcript.verticalScrollBar()
        old_value = scroll.value()
        follow = old_value >= scroll.maximum() - 90
        font_size = self.preferences.value("fontSize", 13, type=int)
        chunks = [f"<html><head><style>body{{color:#e6e6e6;font-family:'Segoe UI Variable Text','Segoe UI',Tahoma;font-size:{font_size}px;}}p{{line-height:150%;}}a{{color:#76b900;}}</style></head><body>"]
        if not self.messages:
            chunks.append('<p align="center" style="margin-top:110px; margin-bottom:0; color:#76b900; font-family:Georgia; font-size:64px;"><b>π</b></p>')
            chunks.append('<p align="center" style="margin-top:6px; color:#8a8a8a;">یک گفت‌وگو انتخاب کن یا گفت‌وگوی جدید بساز</p>')
            chunks.append('<p align="center" style="color:#555555; font-size:11px;">Ctrl+K جست‌وجو  ·  Ctrl+R اتصال مجدد</p>')
        tools = []

        def flush_tools():
            if not tools:
                return
            parts = []
            for tool_name in tools:
                if parts and parts[-1][0] == tool_name:
                    parts[-1][1] += 1
                else:
                    parts.append([tool_name, 1])
            summary = " · ".join(n + (f" ×{c}" if c > 1 else "") for n, c in parts)
            chunks.append(f'<p dir="rtl" style="margin:3px 6px; color:#6f6f6f; font-size:{max(10, font_size - 2)}px;"><span style="color:#76b900;">●</span>&nbsp; ابزار: {html.escape(summary)}</p>')
            tools.clear()

        tool_prefix = "اجرای ابزار: "
        for i, message in enumerate(self.messages):
            text = str(message.get("text", ""))
            if not text.strip():
                continue
            role = message.get("role", "assistant")
            if role == "assistant" and text.startswith(tool_prefix) and "\n" not in text:
                # Tool-only steps are shown as one quiet line instead of a full message card.
                tools.extend(n.strip() for n in text[len(tool_prefix):].split(",") if n.strip())
                continue
            flush_tools()
            name = "شما" if role == "user" else "pi" + (" · " + message.get("model", "") if message.get("model") else "")
            color = "#76b900" if role == "user" else "#9a9a9a"
            bar = "#76b900" if role == "user" else "#333333"
            background = "#131313" if role == "user" else "#0e0e0e"
            direction = "ltr"
            for char in text:
                bidi = unicodedata.bidirectional(char)
                if bidi in ("R", "AL", "L"):
                    direction = "rtl" if bidi in ("R", "AL") else "ltr"
                    break
            shown = text if message.get("expanded") else text[:18000]
            safe = html.escape(shown).replace("\n", "<br>")
            more = f'<p dir="rtl" style="margin:0 16px 12px 16px;"><a href="more:{i}">نمایش ادامهٔ پیام</a></p>' if len(shown) < len(text) else ""
            chunks.append(
                '<table width="100%" cellspacing="0" cellpadding="0" style="margin-top:8px; margin-bottom:8px;"><tr>'
                f'<td width="3" bgcolor="{bar}"><p style="margin:0; font-size:1px;">&nbsp;</p></td>'
                f'<td bgcolor="{background}">'
                f'<p dir="rtl" style="color:{color}; margin:12px 16px 4px 16px;"><b>{html.escape(name)}</b></p>'
                f'<p dir="{direction}" style="white-space:pre-wrap; margin:0 16px 14px 16px;">{safe}</p>{more}'
                '</td></tr></table>'
            )
        flush_tools()
        chunks.append("</body></html>")
        self.transcript.setHtml("".join(chunks))
        if scroll_bottom and follow:
            scroll.setValue(scroll.maximum())
        else:
            scroll.setValue(old_value)

    def transcript_link(self, url):
        if url.scheme() == "more":
            try:
                index = int(url.path())
                self.messages[index]["expanded"] = True
                self.render(scroll_bottom=False)
            except (ValueError, IndexError):
                pass

    def toggle_log(self):
        visible = not self.log_view.isVisible()
        self.log_view.setVisible(visible)
        self.log_button.setText("پنهان‌کردن فعالیت pi" if visible else "نمایش فعالیت pi")

    def settings(self):
        self.advanced_settings()

    def extension_ui(self, record):
        method = record.get("method")
        title = str(record.get("title", "pi"))
        if method == "notify":
            self.log(record.get("message", ""))
            if record.get("notifyType") in ("warning", "error"):
                self.show_error(record.get("message", ""))
            return
        if method in ("setStatus", "setWidget"):
            text = record.get("statusText") or "\n".join(record.get("widgetLines") or [])
            if text:
                self.log(text)
            return
        if method == "setTitle":
            self.setWindowTitle("Pi Chats — " + title)
            return
        if method == "set_editor_text":
            self.composer.setPlainText(str(record.get("text", "")))
            return
        response = {"type": "extension_ui_response", "id": record.get("id"), "cancelled": True}
        if method == "confirm":
            dialog = QMessageBox(QMessageBox.Icon.Question, title, str(record.get("message", "")), QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No, self)
            dialog.button(QMessageBox.StandardButton.Yes).setText("بله")
            dialog.button(QMessageBox.StandardButton.No).setText("خیر")
            dialog.setDefaultButton(QMessageBox.StandardButton.No)
            if record.get("timeout"):
                QTimer.singleShot(record["timeout"], dialog.reject)
            response = {"type": "extension_ui_response", "id": record.get("id"), "confirmed": dialog.exec() == QMessageBox.StandardButton.Yes}
        elif method in ("select", "input", "editor"):
            dialog = QInputDialog(self)
            dialog.setWindowTitle(title)
            dialog.setLabelText(str(record.get("placeholder", title)))
            if method == "select":
                dialog.setComboBoxItems([str(o) for o in record.get("options", [])])
                dialog.setComboBoxEditable(False)
            else:
                dialog.setTextValue(str(record.get("prefill", "")))
                if method == "editor":
                    dialog.setOption(QInputDialog.InputDialogOption.UsePlainTextEditForTextInput)
            dialog.setOkButtonText("تأیید")
            dialog.setCancelButtonText("انصراف")
            if record.get("timeout"):
                QTimer.singleShot(record["timeout"], dialog.reject)
            if dialog.exec() == QDialog.DialogCode.Accepted:
                response = {"type": "extension_ui_response", "id": record.get("id"), "value": dialog.textValue()}
        else:
            return
        if self.rpc and self.rpc.running:
            self.rpc.send_record(response)

    def closeEvent(self, event):
        if self.installation_dialog and self.installation_dialog.worker:
            event.ignore()
            self.installation_dialog.raise_()
            self.installation_dialog.activateWindow()
            return
        if self.busy:
            answer = QMessageBox.question(self, "بستن برنامه", "pi هنوز در حال کار است. پاسخ متوقف و برنامه بسته شود؟", QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No, QMessageBox.StandardButton.No)
            if answer != QMessageBox.StandardButton.Yes:
                event.ignore()
                return
            if self.rpc and self.ready:
                self.rpc.send("clear_queue")
                self.rpc.send("abort")
        self._closing = True
        self.persist_draft()
        self.preferences.setValue("geometry", self.saveGeometry())
        self.disconnect_pi()
        if self.scanner and self.scanner.isRunning():
            self.scanner.wait()
        event.accept()
