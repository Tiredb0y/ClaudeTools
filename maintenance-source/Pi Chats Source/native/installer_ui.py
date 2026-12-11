"""Persian, asynchronous installation manager for the official pi distribution."""
from __future__ import annotations

from pathlib import Path

from PySide6.QtCore import QThread, Qt, Signal
from PySide6.QtGui import QDesktopServices
from PySide6.QtCore import QUrl
from PySide6.QtWidgets import (QComboBox, QDialog, QDialogButtonBox, QGridLayout,
    QHBoxLayout, QLabel, QLineEdit, QMessageBox, QPlainTextEdit, QProgressBar,
    QPushButton, QVBoxLayout)

from installation import Cancelled, Maintenance, discover


def plain_label(text=""):
    label = QLabel(text)
    label.setTextFormat(Qt.TextFormat.PlainText)
    label.setWordWrap(True)
    label.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
    return label


class MaintenanceThread(QThread):
    line = Signal(str)
    result = Signal(dict)

    def __init__(self, service, operation, scope, parent=None):
        super().__init__(parent)
        self.service, self.operation, self.scope = service, operation, scope
        self.service.log = self.line.emit

    def run(self):
        try:
            result = self.service.execute(self.operation, self.scope)
            result["success"] = True
        except Cancelled as error:
            result = {"success": False, "status": "cancelled", "message": str(error)}
        except Exception as error:
            result = {"success": False, "status": "error", "message": str(error)}
        self.result.emit(result)


class InstallationDialog(QDialog):
    def __init__(self, owner):
        super().__init__(owner)
        self.owner = owner
        self.worker = None
        self.result_data = {}
        self.last_operation = ""
        self.reconnect_when_closed = False
        self.setWindowTitle("مدیریت نصب و به‌روزرسانی pi")
        self.resize(780, 650)
        self.setMinimumSize(640, 520)
        layout = QVBoxLayout(self)
        layout.setSpacing(12)
        self.version_label = plain_label()
        font = self.version_label.font()
        font.setPointSize(13)
        font.setBold(True)
        self.version_label.setFont(font)
        layout.addWidget(self.version_label)
        self.path = QLineEdit()
        self.path.setReadOnly(True)
        self.path.setLayoutDirection(Qt.LayoutDirection.LeftToRight)
        layout.addWidget(self.path)
        self.detail = plain_label()
        layout.addWidget(self.detail)
        buttons = QGridLayout()
        self.install_button = QPushButton("نصب خودکار pi")
        self.install_button.setObjectName("primary")
        self.install_button.clicked.connect(lambda: self.start_operation("install"))
        buttons.addWidget(self.install_button, 0, 0)
        self.check_button = QPushButton("بررسی نسخهٔ جدید")
        self.check_button.clicked.connect(lambda: self.start_operation("check"))
        buttons.addWidget(self.check_button, 0, 1)
        self.detect_button = QPushButton("بازخوانی وضعیت نصب")
        self.detect_button.clicked.connect(self.refresh_status)
        buttons.addWidget(self.detect_button, 0, 2)
        self.scope = QComboBox()
        for title, flag in [("به‌روزرسانی خود pi", ""), ("تازه‌سازی فهرست مدل‌ها", "--models"), ("به‌روزرسانی افزونه‌ها", "--extensions"), ("pi و تمام افزونه‌ها", "--all")]:
            self.scope.addItem(title, flag)
        buttons.addWidget(self.scope, 1, 0)
        self.update_button = QPushButton("به‌روزرسانی")
        self.update_button.setObjectName("primary")
        self.update_button.clicked.connect(lambda: self.start_operation("update"))
        buttons.addWidget(self.update_button, 1, 1)
        self.remove_button = QPushButton("حذف کامل pi")
        self.remove_button.setObjectName("danger")
        self.remove_button.clicked.connect(self.confirm_uninstall)
        buttons.addWidget(self.remove_button, 1, 2)
        layout.addLayout(buttons)
        network = QHBoxLayout()
        network.addWidget(plain_label("اتصال دانلود:"))
        self.network = QComboBox()
        self.network.addItem("تنظیمات سیستم / پروکسی محیط", False)
        self.network.addItem("اتصال مستقیم (بدون پروکسی)", True)
        self.network.setCurrentIndex(1 if owner.preferences.value("maintenanceDirect", False, type=bool) else 0)
        self.network.currentIndexChanged.connect(lambda index: owner.preferences.setValue("maintenanceDirect", bool(self.network.currentData())))
        network.addWidget(self.network, 1)
        site = QPushButton("سایت رسمی pi")
        site.clicked.connect(lambda: QDesktopServices.openUrl(QUrl("https://pi.dev/")))
        network.addWidget(site)
        layout.addLayout(network)
        self.status = plain_label("بررسی وضعیت نصب، محلی است و چیزی دانلود نمی‌کند.")
        layout.addWidget(self.status)
        self.progress = QProgressBar()
        self.progress.setTextVisible(False)
        self.progress.hide()
        layout.addWidget(self.progress)
        self.log = QPlainTextEdit()
        self.log.setReadOnly(True)
        self.log.setMaximumBlockCount(2000)
        self.log.setLayoutDirection(Qt.LayoutDirection.LeftToRight)
        self.log.setPlaceholderText("گزارش نصب و به‌روزرسانی اینجا نمایش داده می‌شود.")
        layout.addWidget(self.log, 1)
        layout.addWidget(plain_label("حذف کامل، نصب pi، تنظیمات، افزونه‌ها، کش و ابزارهای همراه را پاک می‌کند. فقط گفت‌وگوها و اطلاعات اتصال API حفظ می‌شوند. وابستگی‌های مشترکِ برنامه‌های دیگر حذف نمی‌شوند."))
        footer = QHBoxLayout()
        self.cancel_button = QPushButton("توقف عملیات")
        self.cancel_button.clicked.connect(self.cancel_operation)
        self.cancel_button.setEnabled(False)
        footer.addWidget(self.cancel_button)
        footer.addStretch()
        self.close_buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Close)
        self.close_buttons.button(QDialogButtonBox.StandardButton.Close).setText("بستن")
        self.close_buttons.rejected.connect(self.reject)
        footer.addWidget(self.close_buttons)
        layout.addLayout(footer)
        self.refresh_status()

    def refresh_status(self):
        self.info = discover(self.owner.config.agent_dir, self.owner.config.node)
        info = self.info
        if info.installed:
            self.version_label.setText("pi نصب شده است · نسخهٔ " + info.version)
            self.path.setText(info.launcher)
            self.detail.setText(info.detail + (" · آمادهٔ اجرا" if info.ready else " · Node.js پیدا نشد؛ مسیر آن را در تنظیمات اتصال بررسی کنید."))
        else:
            self.version_label.setText("نصب pi کامل نیست" if info.kind == "incomplete" else "pi نصب نیست" if info.kind == "missing" else "نیاز به بررسی مسیر نصب pi")
            self.path.setText(str(self.owner.config.agent_dir))
            self.detail.setText(info.detail)
        idle = self.worker is None
        self.install_button.setEnabled(idle)
        self.check_button.setEnabled(idle)
        self.detect_button.setEnabled(idle)
        self.update_button.setEnabled(idle and info.installed)
        self.remove_button.setEnabled(idle and info.installed)
        self.scope.setEnabled(idle and info.installed)
        self.network.setEnabled(idle)

    def confirm_uninstall(self):
        if self.worker:
            return
        answer = QMessageBox(self)
        answer.setWindowTitle("حذف کامل pi")
        answer.setTextFormat(Qt.TextFormat.PlainText)
        answer.setText("pi به‌طور کامل حذف شود؟\nنصب، تنظیمات، افزونه‌ها، کش و ابزارهای همراه پاک می‌شوند.\nفقط گفت‌وگوها و اطلاعات API حفظ می‌شوند. برای گفت‌وگوی دوباره باید pi را نصب کنید.")
        answer.setStandardButtons(QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No)
        answer.setDefaultButton(QMessageBox.StandardButton.No)
        answer.button(QMessageBox.StandardButton.Yes).setText("بله، حذف شود")
        answer.button(QMessageBox.StandardButton.No).setText("انصراف")
        if answer.exec() == QMessageBox.StandardButton.Yes:
            self.start_operation("uninstall")

    def start_operation(self, operation):
        if self.worker:
            return
        if operation not in ("install", "check", "update", "uninstall"):
            return
        self.refresh_status()
        if operation == "install" and self.info.installed:
            self.status.setText("pi قبلاً نصب شده است؛ هیچ فایلی دانلود نشد. نسخهٔ نصب‌شده: " + self.info.version)
            self.log.appendPlainText(self.status.text())
            return
        if operation in ("update", "uninstall") and not self.info.installed:
            self.status.setText("pi نصب نیست؛ ابتدا «نصب خودکار pi» را بزنید.")
            return
        if self.owner.busy:
            self.status.setText("ابتدا اجرای فعلی pi را متوقف کنید.")
            return
        if operation in ("install", "update", "uninstall"):
            self.reconnect_when_closed = self.reconnect_when_closed or self.owner.ready
            self.owner.persist_draft()
            self.owner.disconnect_pi()
            self.owner.status_label.setText("در حال مدیریت نصب pi…")
        self.last_operation = operation
        self.result_data = {}
        self.log.clear()
        self.status.setText({"install": "در حال نصب pi و پیش‌نیازهای لازم…", "check": "در حال بررسی نسخهٔ رسمی…", "update": "در حال به‌روزرسانی…", "uninstall": "در حال حذف کامل pi و پاک‌سازی تنظیمات و افزونه‌ها…"}[operation])
        service = Maintenance(self.owner.config.agent_dir, self.owner.config.session_dir, self.owner.config.node, direct=bool(self.network.currentData()))
        worker = MaintenanceThread(service, operation, self.scope.currentData() if operation == "update" else "", self)
        self.worker = worker
        worker.line.connect(self.log.appendPlainText)
        worker.result.connect(self.receive_result)
        worker.finished.connect(self.operation_finished)
        self.progress.setRange(0, 0)
        self.progress.show()
        self.cancel_button.setEnabled(True)
        self.refresh_status()
        worker.start()

    def receive_result(self, result):
        self.result_data = result

    def operation_finished(self):
        worker = self.worker
        self.worker = None
        if worker:
            worker.deleteLater()
        self.progress.hide()
        self.cancel_button.setEnabled(False)
        self.refresh_status()
        data = self.result_data
        status, version = data.get("status"), data.get("version", "")
        if not data.get("success"):
            message = data.get("message", "عملیات کامل نشد.")
            if status == "error" and self.last_operation in ("install", "check", "update"):
                message += "\nاگر پروکسی خاموش یا نامعتبر است، حالت «اتصال مستقیم» را امتحان کنید."
        elif status == "already_installed":
            message = "pi قبلاً نصب شده است؛ هیچ فایلی دانلود نشد. نسخهٔ " + version
        elif status == "installed":
            message = "pi با موفقیت نصب شد؛ نسخهٔ " + version
        elif status == "available":
            message = "نسخهٔ جدید در دسترس است: " + data.get("latest", "") + (" · نسخهٔ نصب‌شده: " + version if version else " · برای دریافت، نصب خودکار را بزنید.")
        elif status == "current":
            message = "pi به‌روز است؛ نسخهٔ " + version
            if data.get("latest") and data["latest"] != version:
                message = "نسخهٔ نصب‌شده جدیدتر از نسخهٔ عمومی pi.dev است: " + version
        elif status == "updated":
            message = "به‌روزرسانی با موفقیت پایان یافت؛ نسخهٔ pi: " + version
        elif status == "uninstalled":
            message = "pi و تنظیمات و افزونه‌هایش حذف شدند؛ گفت‌وگوها و اطلاعات API حفظ شدند."
            if data.get("apiBackup"):
                message += "\nکلیدهای اضافیِ داخل تنظیمات در api-keys-preserved.json حفظ شدند."
            for preference in ("autoCompaction", "autoRetry"):
                self.owner.preferences.remove(preference)
            self.owner.preferences.sync()
            self.reconnect_when_closed = False
            if data.get("anotherInstallation"):
                message += "\nیک نصب دیگر pi نیز پیدا شد و اکنون در وضعیت بالا نمایش داده می‌شود."
        else:
            message = "عملیات پایان یافت."
        self.status.setText(message)
        self.log.appendPlainText(message)
        if self.last_operation != "check":
            info = self.info
            self.owner.config.launcher = Path(info.launcher) if info.launcher else self.owner.config.agent_dir / "bin/pi-launcher.js"
            if info.node:
                self.owner.config.node = info.node
            self.owner.status_label.setText("pi آماده است؛ برای اتصال، «اتصال به pi» را بزنید." if info.ready else "pi آمادهٔ اجرا نیست؛ از «مدیریت pi» نصب را بررسی کنید.")
        self.owner.install_button.setToolTip(self.version_label.text())

    def cancel_operation(self):
        if self.worker:
            self.cancel_button.setEnabled(False)
            self.status.setText("درخواست توقف ارسال شد؛ در حال پایان‌دادن به عملیات…")
            self.worker.service.cancel()

    def reject(self):
        if self.worker:
            self.status.setText("عملیات در حال اجراست؛ ابتدا پایان آن را صبر کنید یا «توقف عملیات» را بزنید.")
            return
        super().reject()

    def closeEvent(self, event):
        if self.worker:
            event.ignore()
            self.reject()
            return
        super().closeEvent(event)
