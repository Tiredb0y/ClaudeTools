"""Remove pi-owned profile resources while preserving history and API material.
Never delete a whole configured agent directory or follow resource symlinks.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import uuid
from pathlib import Path

# Known global pi resources. Unknown user files and external project paths are
# never treated as disposable merely because they are near the installation.
RESOURCE_NAMES = (
    "settings.json", "models-store.json", "mcp.json", "trust.json", "state.json",
    "extensions", "skills", "prompts", "themes", "npm", "node_modules", "git",
    "tools", "cache", "caches", "backups", "network", "logs", "tmp", "state",
    "mcp-cache", "win-git-bash", "pi-debug.log", "last-version",
)
BIN_NAMES = ("pi", "pi.cmd", "pi.ps1", "pi-launcher.js", "rg.exe", "fd.exe")
KEY_BACKUP = "api-keys-preserved.json"


def validate_profile(agent):
    agent = Path(agent).resolve()
    home = Path.home().resolve()
    shared = {home, Path(agent.anchor), home / "Desktop", home / "Documents", home / "Downloads", home / ".pi"}
    if agent in shared:
        raise ValueError("مسیر پروفایل pi یک پوشهٔ عمومی است؛ برای جلوگیری از حذف فایل‌های دیگر، پاک‌سازی متوقف شد.")
    return agent


def credential_values(value):
    """Keep recognized credential fields and their dictionary/list context."""
    if isinstance(value, dict):
        result = {}
        for name, item in value.items():
            key = re.sub(r"[^a-z0-9]", "", str(name).lower())
            sensitive = key in ("auth", "authorization", "credentials", "password", "headers", "key", "keys") or key.endswith(("apikey", "token", "secret", "password"))
            if sensitive and item not in (None, "", {}, []):
                result[name] = item
            else:
                nested = credential_values(item)
                if nested is not None:
                    result[name] = nested
        return result or None
    if isinstance(value, list):
        result = [credential_values(item) for item in value]
        return result if any(item is not None for item in result) else None
    if isinstance(value, str) and (re.search(r"https?://[^\s/@]+:[^\s/@]+@", value) or re.search(r"[?&](api[-_]?key|token|secret)=", value, re.I)):
        return value
    return None


def profile_files(directory, suffixes):
    directory = Path(directory)
    if not directory.is_dir() or directory.is_symlink() or getattr(directory, "is_junction", lambda: False)():
        return
    for root, dirs, names in os.walk(directory, followlinks=False):
        dirs[:] = [name for name in dirs if not (Path(root) / name).is_symlink() and not getattr(Path(root) / name, "is_junction", lambda: False)()]
        for name in names:
            if name.lower().endswith(suffixes):
                yield Path(root) / name


def preserve_config_credentials(agent):
    """Auth/models stay in place. Save additional API fields before reset.
    No secret values are ever logged. Invalid JSON is preserved rather than
    risking loss of credentials that could not be parsed.
    """
    agent = validate_profile(agent)
    files = [agent / name for name in ("settings.json", "mcp.json", "models-store.json")]
    for directory in (agent / "network", agent / "backups"):
        for file in profile_files(directory, (".json", ".json.bak", ".json.backup")):
            files.append(file)
            if len(files) > 256:
                raise ValueError("تعداد فایل‌های تنظیمات برای بررسی امن کلیدها زیاد است؛ هیچ پاک‌سازی انجام نشد.")
    records = []
    for file in files:
        if not file.is_file():
            continue
        if file.stat().st_size > 2 * 1024 * 1024:
            raise ValueError("فایل تنظیمات برای بررسی امن کلیدها بزرگ است؛ پاک‌سازی انجام نشد: " + file.name)
        raw = file.read_text(encoding="utf-8-sig")
        try:
            secrets = credential_values(json.loads(raw))
        except ValueError:
            secrets = {"unparsedConfiguration": raw}
        if secrets is not None:
            records.append({"source": str(file.relative_to(agent)), "values": secrets})
    if not records:
        return False
    backup = agent / KEY_BACKUP
    if backup.is_symlink():
        raise ValueError("فایل حفظ کلیدهای API پیوند است؛ برای حفظ اطلاعات، پاک‌سازی متوقف شد.")
    if backup.exists():
        previous = json.loads(backup.read_text(encoding="utf-8-sig"))
        if not isinstance(previous, dict) or not isinstance(previous.get("saved"), list):
            raise ValueError("فایل قبلی حفظ کلیدهای API معتبر نیست؛ بازنویسی و پاک‌سازی انجام نشد.")
    else:
        previous = {"schemaVersion": 1, "saved": []}
    for record in records:
        if record not in previous["saved"]:
            previous["saved"].append(record)
    temporary = agent / (".api-keys-" + uuid.uuid4().hex + ".tmp")
    try:
        with temporary.open("x", encoding="utf-8") as output:
            os.chmod(temporary, 0o600)
            json.dump(previous, output, ensure_ascii=False, indent=2)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, backup)
    finally:
        if temporary.exists():
            temporary.unlink()
    return True


def cleanup_targets(agent, session_dir, *, include_install=False):
    agent = validate_profile(agent)
    session = Path(session_dir).resolve()
    if agent.is_relative_to(session):
        raise ValueError("پوشهٔ مکالمه با کل پروفایل هم‌پوشانی دارد؛ برای حفظ گفت‌وگوها، پاک‌سازی متوقف شد.")
    protected = [agent / "auth.json", agent / "models.json", agent / KEY_BACKUP,
                 agent / "sessions", agent / ".sessions-pi-chats-trash", session,
                 session.parent / ("." + session.name + "-pi-chats-trash")]
    protected.extend(profile_files(agent / "backups", (".jsonl",)))
    for credential in (agent / "auth.json", agent / "models.json"):
        if credential.is_symlink():
            target = Path(os.readlink(credential))
            protected.append(Path(os.path.abspath(credential.parent / target)))
    protected += [path.resolve() for path in protected]
    result = []

    def include(path):
        if not path.exists() and not path.is_symlink():
            return
        if any(path == keep or path.is_relative_to(keep) for keep in protected):
            return
        if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
            if not any(keep.is_relative_to(path) for keep in protected):
                result.append(path)  # Rename the link only; never traverse its target.
        elif any(keep.is_relative_to(path) for keep in protected):
            if path.is_dir():
                for child in path.iterdir():
                    include(child)
        else:
            result.append(path)

    if include_install:
        include(agent / "install")
    for name in RESOURCE_NAMES:
        include(agent / name)
    bin_dir = agent / "bin"
    if bin_dir.is_symlink() or getattr(bin_dir, "is_junction", lambda: False)():
        raise ValueError("پوشهٔ راه‌انداز پیوند است؛ پاک‌سازی خودکار انجام نشد.")
    for name in BIN_NAMES:
        include(bin_dir / name)
    return result


def move_to_staging(agent, targets):
    """Move only the explicit deletion plan, rolling back a failed preparation."""
    agent = validate_profile(agent)
    staging = agent / (".pi-uninstall-" + uuid.uuid4().hex)
    staging.mkdir()
    moved = []
    try:
        for index, source in enumerate(targets):
            target = staging / (str(index) + "-" + source.name)
            source.rename(target)
            moved.append((source, target))
    except OSError:
        for source, target in reversed(moved):
            target.rename(source)
        staging.rmdir()
        raise
    return staging


def remove_staging(staging):
    """Delete the owned staging tree without the legacy Windows path limit.

    Staging adds a UUID component to dependency paths that may already approach
    MAX_PATH. Python's Windows rmtree removes nested junctions without traversing
    their targets. Reject a reparse at the staging root before calling it.
    """
    path = os.path.abspath(os.fspath(staging))
    if os.name == "nt":
        info = os.lstat(path)
        if info.st_file_attributes & 0x400:
            raise ValueError("The uninstall staging root must not be a reparse point.")
        if not path.startswith("\\\\?\\"):
            path = "\\\\?\\UNC\\" + path[2:] if path.startswith("\\\\") else "\\\\?\\" + path
    shutil.rmtree(path)


def clean_profile(agent, session_dir):
    agent = validate_profile(agent)
    targets = cleanup_targets(agent, session_dir)
    keys_saved = preserve_config_credentials(agent)
    if targets:
        staging = move_to_staging(agent, targets)
        try:
            remove_staging(staging)
        except OSError as error:
            raise RuntimeError("پاک‌سازی بعضی فایل‌های pi کامل نشد: " + str(staging)) from error
    try:
        (agent / "bin").rmdir()
    except OSError:
        pass
    return keys_saved
