"""Recoverable session removal and local transcript export."""
from __future__ import annotations

import html
import json
import os
import time
import uuid
from pathlib import Path


class SessionTrash:
    def __init__(self, session_root: Path):
        self.root = session_root.resolve()
        self.directory = self.root.parent / ("." + self.root.name + "-pi-chats-trash")

    def _inside(self, file: Path):
        if file.is_symlink() or not file.resolve().is_relative_to(self.root):
            raise ValueError("فقط فایل‌های اصلی داخل پوشهٔ گفت‌وگوها قابل حذف یا بازیابی هستند.")

    def remove(self, file: Path, title="") -> dict:
        self._inside(file)
        if not file.is_file() or file.suffix.lower() != ".jsonl":
            raise FileNotFoundError("فایل گفت‌وگو پیدا نشد.")
        folder = self.directory / uuid.uuid4().hex
        folder.mkdir(parents=True)
        record = {"original": str(file.resolve()), "title": title, "deletedAt": time.time_ns()}
        manifest = folder / "manifest.json"
        try:
            manifest.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
            # Same volume as the archive: preserve every byte and never reserialize.
            os.replace(file, folder / "session.deleted")
        except Exception:
            manifest.unlink(missing_ok=True)
            folder.rmdir()
            raise
        return record

    def entries(self) -> list[dict]:
        result = []
        if not self.directory.exists():
            return result
        for folder in self.directory.iterdir():
            if not folder.is_dir() or folder.is_symlink():
                continue
            try:
                record = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
                self._inside(Path(record["original"]))
                if (folder / "session.deleted").is_file():
                    result.append({**record, "folder": str(folder)})
            except (OSError, ValueError, KeyError, TypeError):
                continue
        return sorted(result, key=lambda r: r["deletedAt"], reverse=True)

    def restore(self, record: dict) -> Path:
        original = Path(record["original"])
        self._inside(original)
        folder = Path(record["folder"]).resolve()
        if folder.parent != self.directory.resolve() or not (folder / "session.deleted").is_file():
            raise ValueError("نسخهٔ حذف‌شده پیدا نشد.")
        if original.exists():
            raise FileExistsError("فایلی با همین نام وجود دارد؛ برای جلوگیری از بازنویسی، بازیابی انجام نشد.")
        original.parent.mkdir(parents=True, exist_ok=True)
        # link+unlink is atomic with respect to an existing destination and does
        # not silently overwrite a session recreated by another pi process.
        try:
            os.link(folder / "session.deleted", original)
            (folder / "session.deleted").unlink()
        except OSError:
            # Some drives (exFAT, network shares) have no hard links. A plain rename
            # still refuses to replace an existing file on Windows.
            if original.exists():
                raise FileExistsError("فایلی با همین نام وجود دارد؛ برای جلوگیری از بازنویسی، بازیابی انجام نشد.")
            os.rename(folder / "session.deleted", original)
        (folder / "manifest.json").unlink()
        folder.rmdir()
        return original


def export_transcript(file: Path, title: str, messages: list[dict]):
    if file.suffix.lower() == ".html":
        blocks = []
        for message in messages:
            name = "شما" if message.get("role") == "user" else "pi"
            blocks.append("<article><h2>" + name + "</h2><pre dir=\"auto\">" + html.escape(str(message.get("text", ""))) + "</pre></article>")
        content = '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><title>' + html.escape(title) + '</title><style>body{max-width:960px;margin:40px auto;padding:0 24px;font:15px Tahoma,sans-serif;line-height:1.9;color:#222}article{border-top:1px solid #ddd;padding:12px 0}h2{font-size:15px;color:#4c7a00}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;text-align:start}</style></head><body><h1>' + html.escape(title) + '</h1>' + "\n".join(blocks) + '</body></html>'
    else:
        content = title + "\n" + "=" * 40 + "\n\n" + "\n\n".join(("شما" if m.get("role") == "user" else "pi") + ":\n" + str(m.get("text", "")) for m in messages)
    file.write_text(content, encoding="utf-8-sig")
