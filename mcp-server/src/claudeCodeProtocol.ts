// Bounded JSONL framing shared by the independent Claude host and MCP proxy.
import type { Readable } from "node:stream";
export const EXPOSED_TOOLS = new Set([
  "fs_read_file", "fs_write_file", "fs_edit_file", "fs_delete_file", "fs_list_directory", "fs_search_files", "fs_grep",
  "shell_execute", "pi_get_status", "pi_list_sessions",
]);
export function readLines(stream: Readable, limit: number, line: (value: string) => void, fail: () => void, end: () => void = () => {}) {
  let buffer = "", failed = false;
  stream.setEncoding("utf8");
  const invalid = () => { if (!failed) { failed = true; buffer = ""; fail(); } };
  stream.on("data", (chunk: string) => {
    if (failed) return;
    buffer += chunk;
    let boundary: number;
    while ((boundary = buffer.indexOf("\n")) >= 0) {
      const value = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 1);
      if (Buffer.byteLength(value) > limit) { invalid(); return; }
      if (value.trim()) line(value);
      if (failed) return;
    }
    if (Buffer.byteLength(buffer) > limit) invalid();
  });
  stream.on("end", () => { if (!failed && buffer.trim()) line(buffer); buffer = ""; end(); });
  stream.on("error", invalid);
}
