"""Extract a built MSI without installing it; smoke test its runtime resources."""
from __future__ import annotations

from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def assert_packaged_app(source: Path, packaged: Path, bundle: str) -> None:
    # Tauri patches its bundle type inside each installer, then restores UNK in
    # target/release. All bytes outside this one verified marker must match.
    original = source.read_bytes()
    actual = packaged.read_bytes()
    unknown = b"__TAURI_BUNDLE_TYPE_VAR_UNK"
    marker = b"__TAURI_BUNDLE_TYPE_VAR_" + bundle.encode("ascii")
    assert original.count(unknown) == 1, "Release EXE must have exactly one unpatched bundle marker"
    assert actual.count(marker) == 1, f"Packaged EXE must have exactly one {bundle} bundle marker"
    assert actual.replace(marker, unknown, 1) == original, f"{bundle} EXE differs beyond its bundle-type marker"


def msi_tables(installer: Path) -> dict[str, list[list[str]]]:
    """Read layout metadata with the native MSI API in read-only mode."""
    api = ctypes.WinDLL("msi")
    handle = wintypes.UINT
    api.MsiOpenDatabaseW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.POINTER(handle)]
    api.MsiDatabaseOpenViewW.argtypes = [handle, wintypes.LPCWSTR, ctypes.POINTER(handle)]
    api.MsiViewExecute.argtypes = [handle, handle]
    api.MsiViewFetch.argtypes = [handle, ctypes.POINTER(handle)]
    api.MsiRecordGetStringW.argtypes = [handle, handle, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    api.MsiCloseHandle.argtypes = [handle]
    db = handle()
    def check(result):
        if result:
            raise OSError(result, "Read-only MSI query failed")
    check(api.MsiOpenDatabaseW(str(installer), None, ctypes.byref(db)))
    tables = {}
    try:
        for table, columns in {"File": ["File", "Component_", "FileName"], "Component": ["Component", "Directory_"], "Directory": ["Directory", "Directory_Parent", "DefaultDir"]}.items():
            view = handle()
            query = "SELECT " + ", ".join(f"`{column}`" for column in columns) + f" FROM `{table}`"
            check(api.MsiDatabaseOpenViewW(db, query, ctypes.byref(view)))
            try:
                check(api.MsiViewExecute(view, 0))
                rows = []
                while True:
                    record = handle()
                    result = api.MsiViewFetch(view, ctypes.byref(record))
                    if result == 259:  # ERROR_NO_MORE_ITEMS
                        break
                    check(result)
                    try:
                        row = []
                        for index in range(1, len(columns) + 1):
                            size = wintypes.DWORD(32768)
                            text = ctypes.create_unicode_buffer(size.value)
                            check(api.MsiRecordGetStringW(record, index, text, ctypes.byref(size)))
                            row.append(text.value)
                        rows.append(row)
                    finally:
                        api.MsiCloseHandle(record)
                tables[table] = rows
            finally:
                api.MsiCloseHandle(view)
    finally:
        api.MsiCloseHandle(db)
    return tables


def extracted_layout(installer: Path, seven: str, temp: Path) -> Path:
    raw = temp / "raw"
    subprocess.run([seven, "x", str(installer), f"-o{raw}", "-y"], check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    tables = msi_tables(installer)
    components = dict(tables["Component"])
    directories = {key: (parent, name) for key, parent, name in tables["Directory"]}
    layout = temp / "layout"
    def safe_name(value):
        name = value.split(":", 1)[0].split("|")[-1]
        if name in ("", "."):
            return ""
        if name == ".." or any(character in name for character in "/\\:"):
            raise ValueError(f"Unsafe MSI name: {name}")
        return name
    def directory_parts(key, seen=None):
        seen = set() if seen is None else seen
        if key in seen:
            raise ValueError("MSI directory cycle")
        seen.add(key)
        parent, name = directories[key]
        parts = directory_parts(parent, seen) if parent else []
        name = safe_name(name)
        return parts + ([name] if name else [])
    for key, component, name in tables["File"]:
        candidates = list(raw.rglob(key))
        if len(candidates) != 1:
            raise AssertionError(f"7z did not extract exactly one MSI file {key}")
        target = layout.joinpath(*directory_parts(components[component]), safe_name(name))
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(candidates[0], target)
    return layout


@contextmanager
def disposable_directory():
    temporary = tempfile.TemporaryDirectory(prefix="cloudtools-installed-smoke-")
    try:
        yield Path(temporary.name)
    finally:
        # Windows can briefly retain the executed PyInstaller image after wait()
        # returns. Retry deletion, while still failing if cleanup stays blocked.
        for attempt in range(20):
            try:
                temporary.cleanup()
                break
            except PermissionError:
                if attempt == 19:
                    raise
                time.sleep(0.25)


def main() -> None:
    if len(sys.argv) not in (2, 3):
        raise SystemExit("Usage: python scripts/test_installed_layout.py <built.msi> [built-nsis.exe]")
    installer = Path(sys.argv[1]).resolve(strict=True)
    seven = shutil.which("7z")
    node = shutil.which("node")
    if not seven or not node:
        raise SystemExit("7z and an external Node runtime are required for this smoke test")
    with disposable_directory() as temp:
        layout = extracted_layout(installer, seven, temp)
        names = ("agentBridge.mjs", "index.mjs", "terminal.mjs", "pi-maintenance.exe", "cloudtools.exe")
        files = {}
        for name in names:
            candidates = list(layout.rglob(name))
            if len(candidates) != 1:
                raise AssertionError(f"Expected exactly one {name} in MSI, found {len(candidates)}")
            files[name] = candidates[0]
            source = ROOT / "mcp-server" / "dist" / name if name.endswith(".mjs") else ROOT / "src-tauri" / ("resources" if name == "pi-maintenance.exe" else "target/release") / name
            if name == "cloudtools.exe":
                assert_packaged_app(source, files[name], "MSI")
            else:
                assert digest(source) == digest(files[name]), f"MSI contains stale resource: {name}"
        assert not list(layout.rglob("node_modules")), "Runtime unexpectedly includes node_modules"
        assert len({files[name].parent for name in names}) == 1, "Installed runtime resources must be siblings"
        resource_dir = files["agentBridge.mjs"].parent
        if len(sys.argv) == 3:
            nsis = Path(sys.argv[2]).resolve(strict=True)
            nsis_layout = temp / "nsis"
            subprocess.run([seven, "x", str(nsis), f"-o{nsis_layout}", "-y"], check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            nsis_files = []
            for name in names:
                candidates = list(nsis_layout.rglob(name))
                assert len(candidates) == 1, f"Expected exactly one {name} in NSIS"
                if name == "cloudtools.exe":
                    assert_packaged_app(ROOT / "src-tauri/target/release/cloudtools.exe", candidates[0], "NSS")
                else:
                    assert digest(candidates[0]) == digest(files[name]), f"NSIS resource differs from MSI: {name}"
                nsis_files.append(candidates[0])
            assert len({file.parent for file in nsis_files}) == 1, "NSIS runtime resources must be siblings"
            assert not list(nsis_layout.rglob("node_modules")), "NSIS unexpectedly includes node_modules"
            print("PASS NSIS extraction: four exact runtime hashes match MSI; app matches release except verified NSS bundle marker; sibling layout; no node_modules", flush=True)
            print("NSIS SHA256:", digest(nsis), flush=True)
        env = dict(os.environ)
        env.update({"CLOUDTOOLS_TEST_RESOURCE_DIR": str(resource_dir)})
        subprocess.run([node, "test-agent-bridge.mjs"], cwd=ROOT / "mcp-server", env=env, check=True, timeout=240)

        # Only inspect an empty disposable installation. No install/update/uninstall.
        for name in ("local", "roaming", "agent", "sessions", "empty-path"):
            (temp / name).mkdir()
        env.update({"USERPROFILE": str(temp), "HOME": str(temp), "LOCALAPPDATA": str(temp / "local"), "APPDATA": str(temp / "roaming"), "PI_CHATS_HOME": str(temp / "roaming"), "PI_CODING_AGENT_DIR": str(temp / "agent"), "PATH": str(temp / "empty-path"), "NODE_PATH": ""})
        helper = subprocess.run([str(files["pi-maintenance.exe"]), "status", "--agent-dir", str(temp / "agent"), "--session-dir", str(temp / "sessions"), "--node", node], cwd=temp, env=env, check=True, capture_output=True, text=True, encoding="utf-8", timeout=30)
        status = json.loads(helper.stdout.strip())
        assert status["type"] == "status" and not status["installed"] and not status["ready"], status
        assert not any((temp / "agent").iterdir()), "Status changed the empty agent directory"
        print("PASS MSI extracted layout: four exact resource hashes match; app matches release except verified MSI bundle marker; no node_modules; standalone MCP/bridge/terminal fixture; bundled maintenance status with empty PATH and disposable data")
        print("External Node:", node)
        print("MSI SHA256:", digest(installer))


if __name__ == "__main__":
    main()
