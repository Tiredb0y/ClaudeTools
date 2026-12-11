from __future__ import annotations

import os
import shutil
import struct
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "maintenance-source" / "Pi Chats Source" / "native"
ENTRY = SOURCE / "maintenance_cli.py"
BUILD = ROOT / ".build" / "pi-maintenance"
DIST = ROOT / "src-tauri" / "resources"


def main() -> None:
    if os.name != "nt" or struct.calcsize("P") != 8:
        raise SystemExit("The Pi maintenance service must be packaged on 64-bit Windows.")
    if not ENTRY.is_file():
        raise SystemExit(f"Pi Chats maintenance source was not found: {ENTRY}")

    dependency_root = os.environ.get("CLOUDTOOLS_PYTHON_DEPS")
    isolated = Path(dependency_root).expanduser().resolve() if dependency_root else ROOT / ".build" / "python-deps"
    if not (isolated / "PyInstaller").is_dir():
        raise SystemExit("Verified local PyInstaller dependencies are missing. Set CLOUDTOOLS_PYTHON_DEPS to the isolated dependency tree.")
    sys.path.insert(0, str(isolated))
    import PyInstaller.__main__ as pyinstaller

    DIST.mkdir(parents=True, exist_ok=True)
    BUILD.mkdir(parents=True, exist_ok=True)
    pyinstaller.run([
        str(ENTRY), "--name", "pi-maintenance", "--onefile", "--console", "--noconfirm",
        "--distpath", str(DIST), "--workpath", str(BUILD / "work"), "--specpath", str(BUILD),
        "--paths", str(SOURCE), "--hidden-import", "uninstall_data",
        "--exclude-module", "PySide6", "--exclude-module", "pytest", "--exclude-module", "unittest",
    ])
    output = DIST / "pi-maintenance.exe"
    if not output.is_file() or output.stat().st_size < 1_000_000:
        raise SystemExit("The bundled Pi maintenance service was not produced correctly.")
    print(f"Pi maintenance service ready: {output} ({output.stat().st_size / 1024 / 1024:.1f} MB)")


if __name__ == "__main__":
    main()
