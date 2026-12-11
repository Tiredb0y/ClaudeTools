// Claude Code's app-scoped MCP boundary. Pi generation tools are never exposed.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readLines, EXPOSED_TOOLS } from "./claudeCodeProtocol.js";
export { EXPOSED_TOOLS } from "./claudeCodeProtocol.js";
export function startProxy() {
  const [server, workspace] = process.argv.slice(2);
  const endpoint = process.env.CLOUDTOOLS_CLAUDE_GATE;
  const token = process.env.CLOUDTOOLS_CLAUDE_GATE_TOKEN;
  if (!server || !workspace || !endpoint || !token) throw new Error("Missing Claude Code MCP gate configuration");
  const url = new URL(endpoint);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password) throw new Error("Invalid local approval endpoint");
  const childEnv: NodeJS.ProcessEnv = { ...process.env, CLOUDTOOLS_MCP_WORKSPACE: workspace };
  delete childEnv.CLOUDTOOLS_CLAUDE_GATE_TOKEN; delete childEnv.CLOUDTOOLS_CLAUDE_GATE;
  // Direct file/shell tools have no need for the CLI's authentication material.
  for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) delete childEnv[key];
  const child = spawn(process.execPath, [server, "--workspace", workspace], { cwd: workspace, env: childEnv, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const write = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
  const calls = new Map<string | number, { tool: string; operationId: string }>();
  const decisions = new Set<string | number>();
  let closing = false;
  async function gate(route: string, value: unknown, timeout: number) {
    const response = await fetch(new URL(route, url), { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(value), signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error("Permission gate unavailable");
    return await response.json() as { allowed?: boolean };
  }
  readLines(child.stdout, 2_000_000, (line) => {
    void (async () => {
      try {
        const message = JSON.parse(line);
        if (Array.isArray(message.result?.tools)) message.result.tools = message.result.tools.filter((t: { name: string }) => EXPOSED_TOOLS.has(t.name));
        const call = calls.get(message.id); calls.delete(message.id);
        if (call?.tool === "pi_get_status" || call?.tool === "pi_list_sessions") {
          let matches = false;
          try {
            const payload = JSON.parse(message.result.content.find((item: any) => item.type === "text").text);
            const normalize = (value: string) => {
              const root = value.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, "");
              return process.platform === "win32" ? root.toLowerCase() : root;
            };
            const roots = call.tool === "pi_get_status" ? [payload.workspacePath] : (payload.sessions || []).map((s: any) => s.workspace_path);
            matches = message.result.isError === true || roots.every((root: unknown) => typeof root === "string" && normalize(root) === normalize(workspace));
          } catch { /* Malformed status is not forwarded. */ }
          if (!matches) message.result = { isError: true, content: [{ type: "text", text: "Pi session belongs to another workspace or returned invalid status." }] };
        }
        if (call) await gate("/tool-result", { operationId: call.operationId, failed: !!message.error || message.result?.isError === true }, 3000).catch(() => {});
        write(message);
      } catch { /* Never forward malformed/raw output or diagnostics. */ }
    })();
  }, () => { closing = true; child.stdin.end(); process.exitCode = 1; });
  readLines(process.stdin, 100_000, (line) => {
    void (async () => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (!["initialize", "notifications/initialized", "notifications/cancelled", "ping", "tools/list", "tools/call"].includes(message.method)) {
        if (message.id !== undefined) write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method unavailable in Claude Code runtime" } });
        return;
      }
      if (message.method === "tools/call") {
        const name = message.params?.name;
        const deny = () => write({ jsonrpc: "2.0", id: message.id, result: { isError: true, content: [{ type: "text", text: "Tool operation denied by CloudTools permission gate." }] } });
        if (closing || !EXPOSED_TOOLS.has(name) || decisions.size + calls.size >= 8 || decisions.has(message.id) || calls.has(message.id)) { deny(); return; }
        const operationId = randomUUID(); decisions.add(message.id);
        try {
          const decision = await gate("/permission", { operationId, tool: name, input: message.params.arguments || {} }, 125000);
          if (!decision.allowed || closing) { deny(); return; }
          calls.set(message.id, { tool: name, operationId });
        } catch { deny(); return; }
        finally { decisions.delete(message.id); }
      }
      if (!closing && child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`);
    })();
  }, () => { closing = true; child.stdin.end(); process.exitCode = 1; }, () => { closing = true; child.stdin.end(); });
  child.stdin.on("error", () => {});
  child.on("error", () => process.exit(1));
  child.on("exit", (code) => process.exit(code || 0));
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) startProxy();
