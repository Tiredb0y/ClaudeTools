"""Build a single Windows executable in this source project's dist directory."""
from __future__ import annotations

import os
import struct
import sys
from pathlib import Path

from PySide6.QtCore import QBuffer, QIODevice
from PySide6.QtWidgets import QApplication
import PyInstaller.__main__

from window import app_icon

ROOT = Path(__file__).resolve().parent
APP = ROOT.parent
BUILD = APP / ".build"


def make_icon():
    application = QApplication.instance() or QApplication([])
    pixmap = app_icon().pixmap(256, 256)
    buffer = QBuffer()
    buffer.open(QIODevice.OpenModeFlag.WriteOnly)
    pixmap.save(buffer, "PNG")
    png = bytes(buffer.data())
    BUILD.mkdir(parents=True, exist_ok=True)
    icon = BUILD / "pi-chats.ico"
    icon.write_bytes(struct.pack("<HHH", 0, 1, 1) + struct.pack("<BBBBHHII", 0, 0, 0, 0, 1, 32, len(png), 22) + png)
    return icon


def main():
    if sys.platform != "win32" or struct.calcsize("P") != 8:
        raise SystemExit("Build with standard 64-bit Python on 64-bit Windows.")
    icon = make_icon()
    destination = Path(os.environ.get("PI_CHATS_BUILD_OUTPUT", str(APP / "dist"))).resolve()
    destination.mkdir(parents=True, exist_ok=True)
    arguments = [str(ROOT / "main.py"), "--name", "Pi Chats", "--onefile", "--windowed", "--noconfirm",
                 "--distpath", str(destination), "--workpath", str(BUILD / "pyinstaller"), "--specpath", str(BUILD),
                 "--icon", str(icon), "--paths", str(ROOT)]
    for module in ["PySide6.QtWebEngineCore", "PySide6.QtWebEngineWidgets", "PySide6.QtWebEngineQuick", "PySide6.QtQml",
                   "PySide6.QtQuick", "PySide6.QtPdf", "PySide6.QtPdfWidgets", "PySide6.QtMultimedia", "PySide6.QtNetwork",
                   "tkinter", "unittest", "pytest", "test_native", "test_installation", "test_build", "fake_pi", "verify_real_features"]:
        arguments += ["--exclude-module", module]
    PyInstaller.__main__.run(arguments)
    result = destination / "Pi Chats.exe"
    if not result.is_file():
        raise SystemExit("The executable was not produced.")
    print(f"BUILT: {result} ({result.stat().st_size / 1024 / 1024:.1f} MB)", flush=True)


if __name__ == "__main__":
    main()
