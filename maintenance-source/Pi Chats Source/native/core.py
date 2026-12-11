"""Read pi sessions without modifying them; locate the user's installed pi."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import unicodedata
from dataclasses import dataclass
from pathlib import Path


def app_directory() -> Path:
    if os.environ.get("PI_CHATS_HOME"):
        return Path(os.path.expandvars(os.environ["PI_CHATS_HOME"])).expanduser().resolve()
    if getattr(sys, "frozen", False):
        return Path(sys.executable).parent / "Pi Chats"
    return Path(__file__).resolve().parent.parent


def read_json(file: Path, default=None):
    fallback = {} if default is None else default
    try:
        value = json.loads(file.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return fallback
    # Every caller expects an object; a list or string in the file must not crash startup.
    return value if isinstance(value, dict) else fallback


_SEARCH_FOLD = str.maketrans({"ي": "ی", "ى": "ی", "ك": "ک", "ۀ": "ه", "ة": "ه", "أ": "ا", "إ": "ا", "ٱ": "ا", "ؤ": "و",
                              "\u200c": "", "\u200d": "", "\u200e": "", "\u200f": "", "\u0640": "",
                              **{chr(0x0660 + i): str(i) for i in range(10)}, **{chr(0x06F0 + i): str(i) for i in range(10)}})


def normalize_search(text) -> str:
    """Make Persian/Arabic letter, digit and half-space variants compare equal when searching."""
    folded = unicodedata.normalize("NFKC", str(text)).casefold().translate(_SEARCH_FOLD)
    return "".join(c for c in folded if unicodedata.category(c) != "Mn")


def entry_message(entry) -> dict:
    message = entry.get("message") if isinstance(entry, dict) else None
    return message if isinstance(message, dict) else {}


def expanded(value) -> Path:
    return Path(os.path.expandvars(str(value))).expanduser().resolve()


@dataclass
class Config:
    agent_dir: Path
    session_dir: Path
    node: str
    launcher: Path

    @classmethod
    def load(cls):
        local = read_json(app_directory() / "config.json")
        agent = expanded(local.get("agentDir") or os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi" / "agent")
        settings = read_json(agent / "settings.json")
        root = expanded(local.get("sessionDir") or os.environ.get("PI_CODING_AGENT_SESSION_DIR") or settings.get("sessionDir") or agent / "sessions")
        node = local.get("nodePath")
        if not node:
            bundled = Path(os.environ.get("LOCALAPPDATA", "")) / "pi-node" / "current" / "node.exe"
            node = str(bundled) if bundled.is_file() else shutil.which("node") or ""
        from installation import discover
        installed = discover(agent, str(node))
        return cls(agent, root, installed.node or str(node), Path(installed.launcher) if installed.launcher else agent / "bin" / "pi-launcher.js")

    def command(self, session: dict | None = None) -> list[str]:
        if not self.node or not Path(self.node).is_file():
            raise FileNotFoundError("Node.js پیدا نشد. از «مدیریت pi» نصب کنید یا مسیر node.exe را در تنظیمات انتخاب کنید.")
        if not self.launcher.is_file():
            raise FileNotFoundError("pi آمادهٔ اجرا نیست. از دکمهٔ «مدیریت pi» برای نصب یا بررسی وضعیت استفاده کنید.")
        args = [self.node, str(self.launcher), "--agent-dir", str(self.agent_dir), "--mode", "rpc"]
        if session and session.get("file"):
            file = Path(session["file"])
            if not file.is_file():
                raise FileNotFoundError("فایل این گفت‌وگو دیگر وجود ندارد؛ فهرست را تازه کنید.")
            args += ["--session", str(file)]
        else:
            # A new chat is saved next to earlier chats of the same project when known.
            target = Path(session["dir"]) if session and session.get("dir") and Path(session["dir"]).is_dir() else self.session_dir
            args += ["--session-dir", str(target)]
        return args


def message_text(content) -> str:
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    return "\n".join(str(b.get("text", "")) if b.get("type") == "text" else "[تصویر]" for b in content if isinstance(b, dict) and b.get("type") in ("text", "image"))


def parse_jsonl(raw: bytes | str) -> tuple[list[dict], int]:
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8-sig", errors="replace")
    entries, invalid = [], 0
    # Split only on LF: U+2028 and U+2029 are legal inside JSON strings.
    for line in raw.lstrip("\ufeff").split("\n"):
        if not line.strip():
            continue
        try:
            entry = json.loads(line)
            if isinstance(entry, dict):
                entries.append(entry)
        except ValueError:
            invalid += 1
    return entries, invalid


_UNSET = object()


def branch_entries(entries: list[dict], leaf_id=_UNSET) -> list[dict]:
    indexed = {e["id"]: e for e in entries if e.get("type") != "session" and e.get("id")}
    if not indexed:
        return entries  # legacy linear sessions
    if leaf_id is None:
        return []
    cursor = indexed.get(leaf_id) if leaf_id is not _UNSET else next((e for e in reversed(entries) if e.get("type") != "session" and e.get("id")), None)
    active, visited = [], set()
    while cursor and cursor["id"] not in visited:
        active.append(cursor)
        visited.add(cursor["id"])
        cursor = indexed.get(cursor.get("parentId"))
    return list(reversed(active))


def display_message(message: dict) -> dict | None:
    role = message.get("role")
    if role not in ("user", "assistant"):
        return None
    text = message_text(message.get("content"))
    error = message.get("errorMessage", "")
    if error:
        text = (text + "\n\n" + str(error)).strip()
    calls = [b.get("name", "tool") for b in message.get("content", []) if isinstance(b, dict) and b.get("type") == "toolCall"] if isinstance(message.get("content"), list) else []
    if not text.strip() and calls:
        text = "اجرای ابزار: " + ", ".join(calls)
    if not text.strip():
        return None
    return {"role": role, "text": text, "timestamp": message.get("timestamp"), "model": message.get("model", ""), "error": bool(error)}


def messages_from_entries(entries: list[dict], leaf_id=_UNSET) -> list[dict]:
    result = []
    for entry in branch_entries(entries, leaf_id):
        if entry.get("type") == "message":
            message = display_message(entry_message(entry))
            if message:
                result.append(message)
    return result


def parse_session(file: Path, include_messages=False) -> dict | None:
    entries, invalid = parse_jsonl(file.read_bytes())
    header = next((e for e in entries if e.get("type") == "session"), None)
    if not header or not header.get("id") or not isinstance(header.get("cwd"), str):
        return None
    users = [entry_message(e) for e in entries if e.get("type") == "message" and entry_message(e).get("role") == "user"]
    first = " ".join(message_text(users[0].get("content")).split()) if users else ""
    named = next((e.get("name") for e in reversed(entries) if e.get("type") == "session_info" and e.get("name")), "")
    messages = messages_from_entries(entries)
    title = str(named or first or "گفت‌وگوی بدون عنوان")[:180]
    all_text = "\n".join(message_text(entry_message(e).get("content")) for e in entries if e.get("type") == "message" and entry_message(e).get("role") in ("user", "assistant"))
    result = {"key": hashlib.sha256(str(file.resolve()).lower().encode()).hexdigest()[:24], "file": str(file), "cwd": header["cwd"], "title": title,
              "updated": file.stat().st_mtime, "count": len(messages), "search": normalize_search(title + "\n" + header["cwd"] + "\n" + all_text), "invalid": invalid}
    if include_messages:
        result["messages"] = messages
    return result


class SessionIndex:
    def __init__(self):
        self.cache = {}

    def scan(self, root: Path) -> tuple[list[dict], int]:
        result, errors, seen = [], 0, set()
        if not root.exists():
            return [], 0
        if not root.is_dir():
            return [], 1
        for directory, dirs, files in os.walk(root, followlinks=False):
            dirs[:] = [d for d in dirs if not (Path(directory) / d).is_symlink()]
            for name in files:
                if not name.endswith(".jsonl"):
                    continue
                file = Path(directory) / name
                seen.add(str(file))
                try:
                    stat = file.stat()
                    signature = (stat.st_mtime_ns, stat.st_size)
                    cached = self.cache.get(str(file))
                    if not cached or cached[0] != signature:
                        cached = (signature, parse_session(file))
                        self.cache[str(file)] = cached
                    if cached[1]:
                        result.append(cached[1])
                except (OSError, ValueError, TypeError, KeyError, AttributeError):
                    errors += 1
        self.cache = {file: value for file, value in self.cache.items() if file in seen}
        return sorted(result, key=lambda s: s["updated"], reverse=True), errors
