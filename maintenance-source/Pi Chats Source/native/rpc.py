"""Asynchronous, shell-free pi RPC transport. stdout is strict UTF-8 JSONL."""
from __future__ import annotations

import json
import os
import subprocess
import uuid

from PySide6.QtCore import QObject, QProcess, QProcessEnvironment, QTimer, Signal


class RpcClient(QObject):
    record = Signal(dict)
    diagnostic = Signal(str)
    failed = Signal(str)
    started = Signal()
    exited = Signal(int)

    def __init__(self, parent=None):
        super().__init__(parent)
        self.process = QProcess(self)
        self.process.setProcessChannelMode(QProcess.ProcessChannelMode.SeparateChannels)
        self.process.readyReadStandardOutput.connect(self._stdout)
        self.process.readyReadStandardError.connect(self._stderr)
        self.process.started.connect(self.started)
        self.process.errorOccurred.connect(self._error)
        self.process.finished.connect(self._finished)
        self.buffer = bytearray()
        self.closing = False

    @property
    def running(self):
        return self.process.state() != QProcess.ProcessState.NotRunning

    def start(self, command: list[str], cwd: str):
        if self.running:
            raise RuntimeError("یک فرایند pi از قبل به این اتصال وصل است.")
        self.buffer.clear()
        self.closing = False
        self.process.setProgram(command[0])
        self.process.setArguments(command[1:])
        self.process.setWorkingDirectory(cwd)
        # Qt's Windows GUI process launches a redirected console program without
        # injecting keystrokes or opening a separate terminal window.
        environment = QProcessEnvironment.systemEnvironment()
        environment.insert("NO_COLOR", "1")
        environment.insert("FORCE_COLOR", "0")
        self.process.setProcessEnvironment(environment)
        self.process.start()

    def send(self, kind: str, **fields):
        record = {"id": uuid.uuid4().hex, "type": kind, **fields}
        return self.send_record(record)

    def send_record(self, record: dict):
        if not self.running or self.closing:
            raise RuntimeError("ارتباط با pi برقرار نیست.")
        data = json.dumps(record, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"
        if self.process.write(data) < 0:
            raise RuntimeError("ارسال پیام به pi ناموفق بود.")
        return record.get("id")

    def _stdout(self):
        self.buffer.extend(bytes(self.process.readAllStandardOutput()))
        while True:
            index = self.buffer.find(b"\n")
            if index < 0:
                break
            raw = bytes(self.buffer[:index]).rstrip(b"\r")
            del self.buffer[:index + 1]
            if not raw.strip():
                continue
            try:
                value = json.loads(raw)
                if isinstance(value, dict) and not self.closing:
                    self.record.emit(value)
            except (ValueError, UnicodeError):
                self.diagnostic.emit("خروجی غیرمنتظره از pi: " + raw.decode("utf-8", errors="replace")[:500])

    def _stderr(self):
        data = bytes(self.process.readAllStandardError()).decode("utf-8", errors="replace")
        if data.strip():
            self.diagnostic.emit(data.rstrip())

    def _error(self, error):
        if not self.closing and error == QProcess.ProcessError.FailedToStart:
            self.failed.emit("اجرای pi ناموفق بود: " + self.process.errorString())

    def _finished(self, code, status):
        self._stdout()
        self._stderr()
        if not self.closing:
            self.exited.emit(code)

    def close(self, grace_ms=1800):
        self.closing = True
        if not self.running:
            return
        # EOF is pi's documented graceful-shutdown signal.
        self.process.closeWriteChannel()
        if self.process.waitForFinished(grace_ms):
            return
        pid = self.process.processId()
        if os.name == "nt" and pid:
            # Restrict forced cleanup to this client's owned process tree.
            try:
                subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               creationflags=subprocess.CREATE_NO_WINDOW, timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                self.process.kill()
        else:
            self.process.kill()
        self.process.waitForFinished(1500)
