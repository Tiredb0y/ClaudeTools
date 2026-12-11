// Real CLI discovery/authentication + real MCP gate operations. No model replies are mocked.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, writeFile, readFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const resources = path.join(root, "mcp-server", "prototype-dist");
const cli = process.env.CLOUDTOOLS_CLAUDE_CODE || path.join(root, ".build/claude-code-prototype/runtime/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe");
const evidence = path.join(root, ".build/claude-code-prototype");
await mkdir(evidence, { recursive: true });
const temporary = await mkdtemp(path.join(tmpdir(), "cloudtools-code-test-"));
const result = { runtime: "Claude Code CLI", checks: [], authenticatedRoundTrip: "not attempted", passed: false };
const children = [];
function rpc(child) {
  const pending = new Map(); let serial = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const record = JSON.parse(line); const entry = pending.get(record.id);
    if (entry) { pending.delete(record.id); clearTimeout(entry.timer); entry.resolve(record); }
  });
  return (payload, timeout = 45000) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error("RPC acknowledgement timeout")); }, timeout);
    pending.set(id, { resolve, timer }); child.stdin.write(JSON.stringify({ id, ...payload }) + "\n");
  });
}
const launch = (file, args, env) => { const child = spawn(process.execPath, [file, ...args], { env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true }); children.push(child); return child; };
const check = (name) => result.checks.push(name);
const workspace = path.join(temporary, "workspace with spaces یونیکد"); await mkdir(workspace);
const data = path.join(temporary, "prototype");
let host;
let gate;
try {
  const env = { ...process.env, CLOUDTOOLS_CLAUDE_DATA: data, CLOUDTOOLS_CLAUDE_CODE: cli };
  host = launch(path.join(resources, "claudeCodeHost.mjs"), [], env);
  let request = rpc(host);
  const probe = await request({ action: "probe" }); assert(!probe.error, probe.error);
  assert.equal(probe.result.installation.installed, true); assert.match(probe.result.installation.version, /2\.1\.337.*Claude Code/);
  result.version = probe.result.installation.version; result.authenticated = probe.result.installation.authenticated;
  check("Official native CLI version/help/auth-status executed; no credential payload retained");
  const created = await request({ action: "create", input: { workspace } }); assert(!created.error, created.error);
  const first = created.result.selected;
  const created2 = await request({ action: "create", input: { workspace } }); assert.notEqual(created2.result.selected, first);
  const selected = await request({ action: "select", input: { id: first } }); assert.equal(selected.result.selected, first);
  check("Separate app-owned conversation IDs, Unicode/space workspace, explicit selection");
  const invalid = await request({ action: "approve", input: { id: "stale", allow: true } }); assert.match(invalid.error, /expired|another run/);
  check("Stale approval fails closed");
  if (!result.authenticated) {
    const sent = await request({ action: "send", input: { message: "Reply exactly PROTOTYPE_AUTH_TEST. Do not use tools." } });
    assert.match(sent.error, /Authentication required/);
    const state = (await request({ action: "snapshot" })).result;
    assert.equal(state.running, false); assert.equal(state.sessions.find((s) => s.id === first).messages.length, 0);
    result.authenticatedRoundTrip = "BLOCKED: official CLI reports loggedIn=false in the isolated profile; no credentials copied or invented response";
    check("Actual unauthenticated CLI blocks submission before transcript/process mutation");
  } else {
    // A real authenticated run may be enabled only by supplying normal official CLI auth.
    await request({ action: "send", input: { message: "Remember the marker CLOUDTOOLS_REAL_4731. Reply exactly CLOUDTOOLS_REAL_4731. Do not use tools." } });
    const until = async () => {
      const end = Date.now() + 120000;
      while (Date.now() < end) {
        const snapshot = (await request({ action: "snapshot" })).result;
        if (!snapshot.running) return snapshot;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      throw new Error("Real model completion deadline exceeded");
    };
    let state = await until(); let session = state.sessions.find((s) => s.id === first);
    assert.equal(session.status, "completed"); assert.match(session.messages.at(-1).text, /CLOUDTOOLS_REAL_4731/); assert(session.sessionId);
    const sessionId = session.sessionId;
    await request({ action: "send", input: { message: "Reply with the remembered marker only. Do not use tools." } });
    state = await until(); session = state.sessions.find((s) => s.id === first);
    assert.equal(session.status, "completed"); assert.equal(session.sessionId, sessionId); assert.match(session.messages.at(-1).text, /CLOUDTOOLS_REAL_4731/);
    result.authenticatedRoundTrip = "PASS: real CLI response and --resume follow-up";
    check("Real authenticated first turn/follow-up/session continuity");
  }
  await request({ action: "shutdown" });
  await new Promise((resolve) => host.on("close", resolve));
  host = launch(path.join(resources, "claudeCodeHost.mjs"), [], env); request = rpc(host);
  const recovered = (await request({ action: "snapshot" })).result; assert.equal(recovered.sessions.length, 2); assert(recovered.sessions.some((s) => s.id === first)); assert.equal(recovered.selected, first);
  check("Host clean shutdown/restart preserves prototype conversations and selection; no prompt replay");
  // Recovery fixture exercises interrupted-state handling only; it is not a model reply.
  await request({ action: "shutdown" }); await new Promise((resolve) => host.on("close", resolve));
  const saved = JSON.parse(await readFile(path.join(data, "conversations.json"), "utf8"));
  const interrupted = saved.sessions.find((s) => s.id === first);
  interrupted.status = "running"; interrupted.partialText = "RECOVERY_FIXTURE_PARTIAL";
  await writeFile(path.join(data, "conversations.json"), JSON.stringify(saved));
  host = launch(path.join(resources, "claudeCodeHost.mjs"), [], env); request = rpc(host);
  const restart = (await request({ action: "snapshot" })).result;
  const restored = restart.sessions.find((s) => s.id === first);
  assert.equal(restored.status, "interrupted"); assert.equal(restored.messages.at(-1).text, "RECOVERY_FIXTURE_PARTIAL"); assert.equal(restart.running, false);
  check("Explicit recovery fixture retains partial checkpoint as interrupted without launching/replaying a model run");
  // A real MCP proxy/server exercise, with a test HTTP decision provider (not model integration).
  const requests = []; let allow = false;
  gate = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer test-only-token");
    let body = ""; for await (const part of req) body += part;
    requests.push(JSON.parse(body)); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ allowed: allow }));
  });
  await new Promise((resolve) => gate.listen(0, "127.0.0.1", resolve));
  const proxy = launch(path.join(resources, "claudeCodeMcpProxy.mjs"), [path.join(resources, "index.mjs"), workspace], { ...process.env, CLOUDTOOLS_CLAUDE_GATE: `http://127.0.0.1:${gate.address().port}`, CLOUDTOOLS_CLAUDE_GATE_TOKEN: "test-only-token", CLOUDTOOLS_MCP_WORKSPACE: workspace });
  const call = rpc(proxy);
  const init = await call({ jsonrpc: "2.0", method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "prototype-acceptance", version: "1" } } }); assert(init.result);
  proxy.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const tools = await call({ jsonrpc: "2.0", method: "tools/list", params: {} });
  assert.equal(tools.result.tools.length, 10); assert(!tools.result.tools.some((t) => t.name === "pi_send_prompt"));
  check("Real MCP initialize/list exposes 10 gated tools and excludes Pi mutations");
  const args = { workspace_path: workspace, file_path: "permission-proof.txt", content: "REAL_MCP_GATE" };
  let response = await call({ jsonrpc: "2.0", method: "tools/call", params: { name: "fs_write_file", arguments: args } }); assert.equal(response.result.isError, true);
  await assert.rejects(readFile(path.join(workspace, args.file_path)));
  allow = true;
  response = await call({ jsonrpc: "2.0", method: "tools/call", params: { name: "fs_write_file", arguments: args } }); assert(!response.result.isError);
  assert.equal(await readFile(path.join(workspace, args.file_path), "utf8"), "REAL_MCP_GATE");
  assert.deepEqual(requests.at(-1), { tool: "fs_write_file", input: args });
  check("Denied real MCP write creates nothing; approved exact-call write executes");
  response = await call({ jsonrpc: "2.0", method: "tools/call", params: { name: "fs_read_file", arguments: { workspace_path: workspace, file_path: "../outside.txt" } } });
  assert.match(JSON.stringify(response), /escapes|denied/i);
  check("Existing workspace containment remains enforced after approval");
  const previous = requests.length;
  response = await call({ jsonrpc: "2.0", method: "tools/call", params: { name: "pi_send_prompt", arguments: {} } }); assert.equal(response.result.isError, true); assert.equal(requests.length, previous);
  check("Pi execution cannot bypass exposure policy");
  allow = false;
  response = await call({ jsonrpc: "2.0", method: "tools/call", params: { name: "shell_execute", arguments: { workspace_path: workspace, command: "echo PERMISSION_SHELL_TEST", timeout: 5000 } } }); assert.equal(response.result.isError, true);
  allow = true;
  response = await call({ jsonrpc: "2.0", method: "tools/call", params: { name: "shell_execute", arguments: { workspace_path: workspace, command: "echo PERMISSION_SHELL_TEST", timeout: 5000 } } }); assert.match(JSON.stringify(response), /PERMISSION_SHELL_TEST/); assert(!response.result.isError);
  check("Real harmless shell command denied/approved separately through the gate");
  await new Promise((resolve) => gate.close(resolve)); gate = undefined;
  response = await call({ jsonrpc: "2.0", method: "tools/call", params: { name: "fs_read_file", arguments: { workspace_path: workspace, file_path: "permission-proof.txt" } } }); assert.equal(response.result.isError, true);
  check("Gate disconnect denies operations");
  if (!result.authenticated) {
    const mcp = { mcpServers: { cloudtools: { command: process.execPath, args: [path.join(resources, "claudeCodeMcpProxy.mjs"), path.join(resources, "index.mjs"), workspace], env: { CLOUDTOOLS_CLAUDE_GATE: "http://127.0.0.1:1/permission", CLOUDTOOLS_CLAUDE_GATE_TOKEN: "test-only-unavailable" } } } };
    const native = spawn(cli, ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--tools", "", "--strict-mcp-config", "--mcp-config", JSON.stringify(mcp), "--setting-sources", "", "--disable-slash-commands", "--permission-mode", "default", "--allowedTools", "mcp__cloudtools__*", "--settings", JSON.stringify({ disableAllHooks: true })], { cwd: workspace, env: { ...env, CLAUDE_CONFIG_DIR: path.join(data, "cli-profile") }, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    children.push(native);
    const records = [];
    createInterface({ input: native.stdout }).on("line", (line) => { try { records.push(JSON.parse(line)); } catch {} });
    native.stdin.end("Reply exactly CLI_NATIVE_MCP_TEST. Do not use tools.");
    const timer = setTimeout(() => native.kill(), 30000);
    await new Promise((resolve) => native.on("close", resolve)); clearTimeout(timer);
    const init = records.find((r) => r.type === "system" && r.subtype === "init");
    assert(init, "Missing authentic native CLI init event");
    result.nativeExposedTools = init.tools;
    assert.equal(init.tools.length, 10, "Unexpected built-in or inherited tools");
    assert(init.tools.every((name) => name.startsWith("mcp__cloudtools__")));
    assert(records.some((r) => r.type === "result" && r.is_error === true));
    check("Actual CLI stream-json initializes only the 10 dedicated MCP tools, then reports genuine authentication failure");
  }
  proxy.stdin.end(); await new Promise((resolve) => proxy.on("close", resolve));
  result.passed = true;
} catch (error) { result.error = String(error); process.exitCode = 1; }
finally {
  if (gate) gate.close();
  for (const child of children) { if (child.exitCode === null) child.stdin.end(); }
  await new Promise((resolve) => setTimeout(resolve, 500));
  for (const child of children) {
    if (child.exitCode === null) {
      if (process.platform === "win32") await new Promise((resolve) => { const p = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); p.on("close", resolve); });
      else child.kill();
    }
  }
  await rm(temporary, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  result.disposableDataRemoved = true;
  await writeFile(path.join(evidence, "runtime-gate-result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}
