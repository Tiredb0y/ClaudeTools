"""Headless JSON-lines adapter for Pi Chats' existing maintenance service."""
from __future__ import annotations

import argparse
import json
import os
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from installation import Maintenance, discover  # noqa: E402


def emit(record):
    sys.stdout.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=("status", "install", "check", "update", "uninstall"))
    parser.add_argument("--agent-dir", required=True)
    parser.add_argument("--session-dir", required=True)
    parser.add_argument("--node", default="")
    parser.add_argument("--scope", default="", choices=("", "--models", "--extensions", "--all"))
    parser.add_argument("--direct", action="store_true")
    args = parser.parse_args()
    if args.operation == "status":
        info = discover(args.agent_dir, args.node)
        emit({"type": "status", "installed": info.installed, "ready": info.ready, "version": info.version,
              "kind": info.kind, "launcher": info.launcher, "node": info.node, "prefix": info.prefix,
              "package": info.package, "detail": info.detail})
        return 0

    service = Maintenance(args.agent_dir, args.session_dir, args.node, direct=args.direct,
                          log=lambda text: emit({"type": "log", "message": str(text)[:4000]}))

    def watch_cancellation():
        while True:
            line = sys.stdin.readline()
            if not line:
                return
            try:
                if json.loads(line).get("cancel") is True:
                    service.cancel()
                    return
            except (ValueError, AttributeError):
                continue

    threading.Thread(target=watch_cancellation, daemon=True, name="maintenance-cancel-watch").start()
    try:
        result = service.execute(args.operation, args.scope)
        emit({"type": "result", "success": True, **result})
        return 0
    except Exception as error:
        cancelled = error.__class__.__name__ == "Cancelled"
        emit({"type": "result", "success": False, "status": "cancelled" if cancelled else "error",
              "message": str(error)[:8000]})
        return 2 if not cancelled else 1


if __name__ == "__main__":
    raise SystemExit(main())
