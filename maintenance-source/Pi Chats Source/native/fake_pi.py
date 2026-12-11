"""Test-only subprocess implementing enough RPC to exercise the real UI pipes."""
import json
import sys
from pathlib import Path


def emit(record):
    raw = json.dumps(record, ensure_ascii=False).encode("utf-8") + b"\n"
    # Intentionally split inside UTF-8 sequences and records.
    for offset in range(0, len(raw), 19):
        sys.stdout.buffer.write(raw[offset:offset + 19])
        sys.stdout.buffer.flush()


def response(command, data=None, success=True, error=None):
    emit({"type": "response", "id": command.get("id"), "command": command["type"], "success": success, "data": data or {}, "error": error})


session_file = sys.argv[1]
current_model = "fake-model"
current_thinking = "medium"
auto_compaction = True
auto_retry = True
entries = []
try:
    entries = [json.loads(line) for line in Path(session_file).read_text(encoding="utf-8").split("\n") if line.strip()]
except OSError:
    pass
for raw in sys.stdin.buffer:
    command = json.loads(raw)
    kind = command["type"]
    if kind == "get_state":
        response(command, {"model": {"provider": "test", "id": current_model}, "sessionFile": session_file, "thinkingLevel": current_thinking, "autoCompactionEnabled": auto_compaction})
    elif kind == "get_entries":
        values = [e for e in entries if e.get("type") != "session"]
        response(command, {"entries": values, "leafId": values[-1]["id"] if values else None})
    elif kind == "get_available_models":
        response(command, {"models": [{"provider": "test", "id": "fake-model"}, {"provider": "test", "id": "second-model"}]})
    elif kind == "get_available_thinking_levels":
        response(command, {"levels": ["off"] if current_model == "second-model" else ["off", "minimal", "low", "medium", "high", "xhigh", "max"]})
    elif kind == "set_thinking_level":
        if current_model == "second-model" and command["level"] != "off":
            response(command, success=False, error="Unsupported thinking level")
        else:
            current_thinking = command["level"]
            response(command)
            emit({"type": "thinking_level_changed", "level": current_thinking})
    elif kind == "get_commands":
        response(command, {"commands": [{"name": "test-extension", "description": "Test extension command", "source": "extension"}]})
    elif kind == "get_session_stats":
        response(command, {"tokens": {"total": 240, "input": 200, "output": 40}, "cost": 0.002, "contextUsage": {"tokens": 700, "contextWindow": 2000, "percent": 35}})
    elif kind == "set_session_name":
        entry = {"type": "session_info", "id": "name-" + str(len(entries)), "parentId": entries[-1].get("id") if entries else None, "name": command["name"]}
        entries.append(entry)
        with Path(session_file).open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(entry, ensure_ascii=False) + "\n")
        response(command)
        emit({"type": "session_info_changed", "name": command["name"]})
    elif kind == "set_auto_compaction":
        auto_compaction = command["enabled"]
        response(command)
    elif kind == "set_auto_retry":
        auto_retry = command["enabled"]
        response(command)
    elif kind in ("compact", "clone"):
        response(command, {"cancelled": False})
    elif kind == "prompt":
        text = command["message"]
        if text == "reject":
            response(command, success=False, error="Test prompt rejection")
            continue
        if text == "handled" or text.startswith("/test-extension"):
            response(command, {"disposition": "handled"})
            continue
        response(command, {"disposition": "started"})
        emit({"type": "agent_start"})
        user = {"role": "user", "content": text}
        emit({"type": "message_start", "message": user})
        emit({"type": "message_end", "message": user})
        emit({"type": "message_start", "message": {"role": "assistant", "content": [], "model": "fake-model"}})
        emit({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "contentIndex": 0, "delta": "سلام\u2028"}})
        if text == "long":
            emit({"type": "agent_end", "willRetry": True, "messages": []})
            continue
        emit({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "contentIndex": 0, "delta": "native reply"}})
        emit({"type": "message_update", "assistantMessageEvent": {"type": "text_end", "contentIndex": 0, "content": "authoritative block"}})
        emit({"type": "tool_execution_start", "toolCallId": "tool-1", "toolName": "test_tool", "args": {"test": True}})
        emit({"type": "tool_execution_end", "toolCallId": "tool-1", "toolName": "test_tool", "result": {"content": [{"type": "text", "text": "test only"}]}})
        final = {"role": "assistant", "model": "fake-model", "content": [{"type": "text", "text": "پاسخ نهایی از pi"}]}
        if text == "error":
            final.update(errorMessage="Test provider error", stopReason="error")
        emit({"type": "message_end", "message": final})
        emit({"type": "agent_end", "messages": [final], "willRetry": False})
        emit({"type": "agent_settled", "aborted": False})
    elif kind == "abort":
        emit({"type": "agent_settled", "aborted": True})
        response(command)
    elif kind == "set_model":
        current_model = command["modelId"]
        if current_model == "second-model":
            current_thinking = "off"
        response(command, {"provider": command["provider"], "id": current_model})
    elif kind == "clear_queue":
        response(command, {"steering": [], "followUp": []})
    elif kind != "extension_ui_response":
        response(command)
