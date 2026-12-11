#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, toNamespacedPath } from "node:path";
import { createInterface } from "node:readline";
import net from "node:net";

const root = mkdtempSync(join(tmpdir(), "cloudtools-bridge-test-"));
let bridge;
const clients = [];

function startClient(script, args, env, cwd) {
  const child = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  clients.push(child);
  let stdout = "", stderr = "";
  child.stdout.on("data", (data) => { stdout += data; });
  child.stderr.on("data", (data) => { stderr += data; });
  return { child, stdout: () => stdout, stderr: () => stderr };
}

async function mcpRequest(child, id, method, params) {
  const lines = createInterface({ input: child.stdout });
  const response = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { lines.close(); reject(new Error(`MCP ${method} timed out`)); }, 10000);
    lines.on("line", (line) => {
      try {
        const record = JSON.parse(line);
        if (record.id !== id) return;
        clearTimeout(timer);
        lines.close();
        if (record.error) reject(new Error(JSON.stringify(record.error))); else resolve(record.result);
      } catch (error) { clearTimeout(timer); lines.close(); reject(error); }
    });
  });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  return response;
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(read, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await read();
      if (value) return value;
    } catch { /* retry while the bridge starts */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for the isolated Agent Bridge");
}

try {
  const local = join(root, "local");
  const roaming = join(root, "roaming");
  const agent = join(root, "agent");
  const sessions = join(root, "sessions");
  const project = join(root, "project");
  const bin = join(root, "empty-path");
  for (const directory of [local, roaming, agent, sessions, project, bin, join(agent, "bin")]) {
    mkdirSync(directory, { recursive: true });
  }
  writeFileSync(join(roaming, "config.json"), JSON.stringify({ agentDir: agent, sessionDir: sessions, nodePath: process.execPath }));

  const launcher = `
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const nl = String.fromCharCode(10);
const args = process.argv.slice(2);
const value = (key) => { const index = args.indexOf(key); return index < 0 ? undefined : args[index + 1]; };
let sessionFile = value("--session");
if (!sessionFile && value("--session-dir")) {
  sessionFile = path.join(value("--session-dir"), "bridge-test-" + process.pid + ".jsonl");
  fs.writeFileSync(sessionFile, JSON.stringify({ type: "session", id: path.basename(sessionFile, ".jsonl"), cwd: process.cwd() }) + nl);
}
let streaming = false;
let lastStreamingBehavior = null;
let model = { provider: "test", id: "fake-model", input: ["text", "image"] };
let thinkingLevel = "medium";
const crashFile = process.env.CLOUDTOOLS_TEST_CRASH_FILE;
if (crashFile && fs.existsSync(crashFile)) {
  const remaining = Number(fs.readFileSync(crashFile, "utf8")) || 0;
  if (remaining > 0) { fs.writeFileSync(crashFile, String(remaining - 1)); process.exit(17); }
}
const sessionId = sessionFile ? path.basename(sessionFile, ".jsonl") : "startup-session";
const emit = (record) => process.stdout.write(JSON.stringify(record) + nl);
const input = readline.createInterface({ input: process.stdin });
input.on("line", (line) => {
  const command = JSON.parse(line);
  fs.appendFileSync(process.env.CLOUDTOOLS_TEST_COMMANDS, JSON.stringify({ pid: process.pid, ...command }) + nl);
  const response = { type: "response", id: command.id, command: command.type, success: true, data: {} };
  if (command.type === "get_state" && fs.existsSync(path.join(path.dirname(process.env.CLOUDTOOLS_TEST_COMMANDS), "hold-state"))) {
    fs.writeFileSync(path.join(path.dirname(process.env.CLOUDTOOLS_TEST_COMMANDS), "state-held"), String(process.pid));
    return;
  }
  if (command.type === "get_state") response.data = { sessionId, sessionFile, model: fs.existsSync(path.join(path.dirname(process.env.CLOUDTOOLS_TEST_COMMANDS), "text-only-model")) ? { ...model, input: ["text"] } : model, thinkingLevel, isStreaming: streaming, isCompacting: false, lastStreamingBehavior };
  else if (command.type === "get_messages") response.data = { messages: [] };
  else if (command.type === "get_entries") response.data = { entries: [], leafId: null };
  else if (command.type === "get_available_models") response.data = { models: [model] };
  else if (command.type === "get_available_thinking_levels") response.data = { levels: ["off", "medium"] };
  else if (command.type === "get_commands") response.data = { commands: [{ name: "fixture-command" }] };
  else if (command.type === "get_session_stats") response.data = { userMessages: 1, assistantMessages: 1, toolCalls: 0, tokens: { total: 8, input: 5, output: 3 }, cost: 0.001 };
  else if (command.type === "set_model") model = { provider: command.provider, id: command.modelId };
  else if (command.type === "set_thinking_level") thinkingLevel = command.level;
  else if (command.type === "prompt" && command.streamingBehavior === "followUp") {
    lastStreamingBehavior = command.streamingBehavior;
    response.data = { disposition: "queued" };
  } else if (command.type === "prompt" && command.message.startsWith("hold-")) {
    streaming = true;
    process.stderr.write("API_KEY=fixture-secret-token Bearer fixture-bearer-secret " + command.message + "\\n");
    process.stdout.write("non-json provider API_KEY=fixture-stdout-secret " + command.message + nl);
    emit(command.message === "hold-wrapped" ? { type: "event", event: "agent_start" } : { type: "agent_start" });
    response.data = { disposition: "started" };
  } else if (command.type === "prompt") {
    lastStreamingBehavior = command.streamingBehavior || null;
    emit({ type: "agent_start" });
    response.data = { disposition: command.streamingBehavior === "followUp" ? "queued" : "started" };
  } else if (command.type === "abort") {
    streaming = false;
    emit({ type: "agent_settled", aborted: true });
  }
  emit(response);
  if (command.type === "prompt" && !command.message.startsWith("hold-") && command.streamingBehavior !== "followUp") {
    emit({ type: "message_start", message: { role: "assistant" } });
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "fixture reply" } });
    emit({ type: "agent_settled", aborted: false });
  }
});
  input.on("close", () => {
    if (fs.existsSync(process.env.CLOUDTOOLS_TEST_HOLD_EOF)) setInterval(() => {}, 1000);
    else process.exit(0);
  });
`;
  writeFileSync(join(agent, "bin", "pi-launcher.js"), launcher);

  const bridgePort = await freePort();
  const fccPort = await freePort();
  const bridgeScript = join(root, "agentBridge.mjs");
  const resources = process.env.CLOUDTOOLS_TEST_RESOURCE_DIR || join(process.cwd(), "dist");
  for (const name of ["agentBridge.mjs", "index.mjs", "terminal.mjs"]) copyFileSync(join(resources, name), join(root, name));
  const stateFile = join(local, "CloudTools", "agent-bridge.json");
  const isolatedEnv = {
      ...process.env,
      USERPROFILE: root,
      HOME: root,
      PATH: bin,
      APPDATA: roaming,
      LOCALAPPDATA: local,
      PI_CHATS_HOME: roaming,
      PI_CODING_AGENT_DIR: agent,
      CLOUDTOOLS_BRIDGE_PORT: String(bridgePort),
      FCC_PORT: String(fccPort),
      CLOUDTOOLS_TEST_CRASH_FILE: join(root, "crash-count.txt"),
      CLOUDTOOLS_TEST_HOLD_EOF: join(root, "hold-eof"),
      CLOUDTOOLS_TEST_COMMANDS: join(root, "commands.jsonl"),
      FCC_PI_EXECUTABLE: "",
      NODE_PATH: "",
    };
  bridge = spawn(process.execPath, [toNamespacedPath(bridgeScript)], {
    cwd: root,
    env: isolatedEnv,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  bridge.stderr.on("data", (chunk) => { stderr += chunk.toString(); });

  const state = await waitFor(() => {
    if (!existsSync(stateFile)) return null;
    const value = JSON.parse(readFileSync(stateFile, "utf8"));
    return value.pid === bridge.pid ? value : null;
  });
  const base = `http://127.0.0.1:${bridgePort}`;
  const request = async (route, method = "GET", body, token = state.token) => {
    const response = await fetch(base + route, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    return { status: response.status, data };
  };
  await waitFor(async () => {
    const response = await fetch(base + "/health");
    const health = await response.json();
    if (health.status === "error") throw new Error(`${health.error || "bridge startup failed"}\n${stderr}`);
    return health.status === "ready" ? health : null;
  });

  const sessionFile = join(sessions, "existing.jsonl");
  writeFileSync(sessionFile, JSON.stringify({ type: "session", id: "existing", cwd: project }) + "\n");
  await request("/api/v1/chat/connect", "POST", { sessionFile, cwd: project });
  let snapshot = (await request("/api/v1/state")).data;
  if (process.platform === "win32") {
    const nativeResume = await request("/api/v1/chat/connect", "POST", { sessionFile: toNamespacedPath(sessionFile), cwd: project });
    assert.equal(nativeResume.status, 200, "Rust canonical Windows session paths remain inside the configured root");
    snapshot = (await request("/api/v1/state")).data;
    assert.equal(toNamespacedPath(snapshot.sessionFile), toNamespacedPath(sessionFile));
    await request("/api/v1/chat/connect", "POST", { sessionFile, cwd: project });
    snapshot = (await request("/api/v1/state")).data;
  }
  assert.equal(snapshot.sessionFile, sessionFile, "existing transcript is selected in place");

  const mcp = startClient(join(root, "index.mjs"), ["--workspace", project], isolatedEnv, root);
  await mcpRequest(mcp.child, 1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "isolated-smoke", version: "1" } });
  mcp.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const tools = await mcpRequest(mcp.child, 2, "tools/list", {});
  assert(tools.tools.some((tool) => tool.name === "fs_read_file"));
  writeFileSync(join(project, "smoke.txt"), "installed layout fixture");
  const fileResult = await mcpRequest(mcp.child, 3, "tools/call", { name: "fs_read_file", arguments: { workspace_path: project, file_path: "smoke.txt" } });
  assert.equal(JSON.parse(fileResult.content[0].text).content, "installed layout fixture");
  const mcpState = await mcpRequest(mcp.child, 4, "tools/call", { name: "pi_get_status", arguments: {} });
  assert.equal(JSON.parse(mcpState.content[0].text).process.pid, snapshot.process.pid, "standalone MCP attaches to existing sole Pi child");
  mcp.child.kill();

  const terminal = startClient(join(root, "terminal.mjs"), [], isolatedEnv, root);
  await waitFor(() => terminal.stdout().includes("pi> "));
  terminal.child.stdin.write("terminal smoke prompt\n");
  await waitFor(() => terminal.stdout().includes("fixture reply") && terminal.stdout().includes("[Pi settled]"));
  assert(terminal.stdout().includes("[Pi started]"), "terminal renders direct Pi lifecycle events");
  terminal.child.stdin.write("/quit\n");
  await waitFor(() => terminal.child.exitCode === 0);
  assert.equal((await request("/api/v1/state")).data.process.pid, snapshot.process.pid, "terminal quit preserves shared Pi");

  const outside = await request("/api/v1/chat/connect", "POST", { sessionFile: join(root, "outside.jsonl"), cwd: project });
  assert.equal(outside.status, 500, "session files outside the configured root are rejected");

  const beforePrompt = (await request("/api/v1/recent-events?since=0")).data.latest;
  const prompt = await request("/api/v1/prompt", "POST", { message: "safe fixture prompt" });
  assert.equal(prompt.status, 202);
  const events = await waitFor(async () => {
    const result = await request(`/api/v1/recent-events?since=${beforePrompt}`);
    return result.data.events.some((event) => event.record.type === "agent_settled" || event.record.event === "agent_settled") ? result.data : null;
  });
  assert(events.events.some((event) => event.record.type === "message_update" || event.record.event === "message_update"), "streaming text events are delivered");

  await request("/api/v1/prompt", "POST", { message: "hold-for-abort" });
  // Do not poll /state before queueing: get_state must not mask broken direct-event handling.
  const queued = await request("/api/v1/terminal/prompt", "POST", { message: "queue-during-generation" });
  assert.equal(queued.status, 202, "terminal prompt during generation is accepted once");
  snapshot = (await request("/api/v1/state")).data;
  assert.equal(snapshot.state.lastStreamingBehavior, "followUp", "terminal uses Pi's supported follow-up queue mode");
  const blockedSwitch = await request("/api/v1/chat/connect", "POST", { sessionFile: null, cwd: project });
  assert.equal(blockedSwitch.status, 500, "session replacement is refused while streaming");
  await request("/api/v1/abort", "POST", {});
  await waitFor(async () => (await request("/api/v1/state")).data.state?.isStreaming === false);
  await request("/api/v1/prompt", "POST", { message: "hold-wrapped" });
  assert.equal((await request("/api/v1/terminal/prompt", "POST", { message: "wrapped-queue" })).status, 202);
  assert.equal((await request("/api/v1/state")).data.state.lastStreamingBehavior, "followUp", "wrapped agent_start also drives queueing");
  assert.equal((await request("/api/v1/restart", "POST", {})).status, 500, "restart refuses an active response");
  await request("/api/v1/abort", "POST", {});

  // FIXTURE ONLY: actual Pi RPC image bytes, never model consumption.
  const imageBytes = readFileSync(new URL('../scripts/fixtures/attachment.png', import.meta.url));
  const image = { type: 'image', mimeType: 'image/png', data: imageBytes.toString('base64') };
  const target = (await request('/api/v1/rpc', 'POST', { command: 'get_state' })).data.data;
  const bound = { message: 'ATTACHMENT PI FIXTURE\n\nسلام', images: [image], attachmentSessionFile: target.sessionFile, attachmentExpectedModel: { id: target.model.id, provider: target.model.provider } };
  assert.equal((await request('/api/v1/rpc', 'POST', { command: 'prompt', fields: bound })).status, 200);
  const promptRecords = () => readFileSync(join(root, 'commands.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter(q => q.type === 'prompt');
  const delivered = promptRecords().filter(q => q.message === bound.message).at(-1);
  assert.equal(delivered.message, bound.message); assert.deepEqual(delivered.images, [image]);
  assert.equal(createHash('sha256').update(Buffer.from(delivered.images[0].data, 'base64')).digest('hex'), createHash('sha256').update(imageBytes).digest('hex'));
  assert.equal(delivered.attachmentSessionFile, undefined); assert.equal(delivered.attachmentExpectedModel, undefined);
  const countBeforeRefusals = promptRecords().length;
  for (const fields of [
    { ...bound, attachmentSessionFile: join(root, 'wrong-session.jsonl') },
    { ...bound, attachmentExpectedModel: { provider: 'test', id: 'wrong-model' } },
    { ...bound, images: undefined },
    { ...bound, images: [{ ...image, data: 'bm90IGEgcG5n' }] },
    { ...bound, images: Array(5).fill(image) },
  ]) assert.notEqual((await request('/api/v1/rpc', 'POST', { command: 'prompt', fields })).status, 200);
  writeFileSync(join(root, 'text-only-model'), 'fixture');
  assert.notEqual((await request('/api/v1/rpc', 'POST', { command: 'prompt', fields: bound })).status, 200);
  rmSync(join(root, 'text-only-model'));
  assert.equal(promptRecords().length, countBeforeRefusals);
  console.log('FIXTURE ONLY: Pi RPC PNG bytes/SHA256 and exact Unicode text delivered; wrong session/model, missing array, invalid image/count and text-only model refused without prompt');

  const modelChange = await request("/api/v1/rpc", "POST", { command: "set_model", fields: { provider: "test", modelId: "next-model" } });
  assert.equal(modelChange.status, 200);
  const unsupportedField = await request("/api/v1/rpc", "POST", { command: "set_model", fields: { modelId: "next-model", secret: "not-allowed" } });
  assert.equal(unsupportedField.status, 400, "RPC fields are allowlisted");

  const oldPid = snapshot.process.pid;
  writeFileSync(join(root, "hold-eof"), "force the graceful-stop timeout");
  await request("/api/v1/chat/connect", "POST", { sessionFile, cwd: project, force: true });
  rmSync(join(root, "hold-eof"));
  assert.throws(() => process.kill(oldPid, 0), "previous child is confirmed dead after graceful-stop timeout before replacement");
  snapshot = (await request("/api/v1/state")).data;
  assert.equal(snapshot.sessionFile, sessionFile);
  assert.notEqual(snapshot.process.pid, oldPid, "forced reload replaces the prior Pi child");

  await request("/api/v1/chat/connect", "POST", { sessionFile: null, cwd: project });
  snapshot = (await request("/api/v1/state")).data;
  assert(snapshot.sessionFile && snapshot.sessionFile !== sessionFile, "new project chats get a new session file");
  const log = readFileSync(join(local, "CloudTools", "logs", "agent-bridge.log"), "utf8");
  assert(!log.includes("safe fixture prompt"), "prompt contents are not written to the bridge activity log");
  assert(!log.includes("fixture-secret-token") && !log.includes("fixture-bearer-secret") && !log.includes("fixture-stdout-secret") && !log.includes("hold-for-abort"), "stderr, malformed stdout, bearer-like values, and prompts are not persisted");

  const newSession = snapshot.sessionFile;
  const newlyCreatedPid = snapshot.process.pid;
  process.kill(newlyCreatedPid, "SIGTERM");
  snapshot = await waitFor(async () => {
    const current = (await request("/api/v1/state")).data;
    return current.status === "ready" && current.process?.pid !== newlyCreatedPid ? current : null;
  });
  assert.equal(snapshot.sessionFile, newSession, "automatic recovery resumes a newly created transcript");
  const concurrent = await Promise.all([
    request("/api/v1/chat/connect", "POST", { sessionFile, cwd: project, force: true }),
    request("/api/v1/chat/connect", "POST", { sessionFile, cwd: project, force: true }),
  ]);
  assert.deepEqual(concurrent.map((result) => result.status).sort(), [200, 500], "concurrent switches serialize child replacement");
  // Re-select the new transcript after the concurrency probe.
  await request("/api/v1/chat/connect", "POST", { sessionFile: newSession, cwd: project });
  snapshot = (await request("/api/v1/state")).data;
  const crashedPid = snapshot.process.pid;
  writeFileSync(join(root, "crash-count.txt"), "3");
  process.kill(crashedPid, "SIGTERM");
  snapshot = await waitFor(async () => {
    const current = (await request("/api/v1/state")).data;
    return current.status === "error" && current.recovery?.attempt === 3 ? current : null;
  }, 75000);
  assert.equal(snapshot.process, null, "repeated crashes exhaust recovery without a duplicate live Pi child");
  const recoveryEvents = (await request("/api/v1/recent-events?since=0")).data.events;
  assert.equal(recoveryEvents.filter((item) => item.record.type === "pi_recovery_attempt").length, 4, "one successful recovery plus exactly three attempts for the later crash loop");
  const restarted = await request("/api/v1/restart", "POST", {});
  assert.equal(restarted.status, 200, "manual restart recovers after bounded retries");
  snapshot = (await request("/api/v1/state")).data;
  assert.equal(snapshot.status, "ready");
  assert.notEqual(snapshot.process.pid, crashedPid, "recovered Pi uses one replacement process");
  assert.equal(snapshot.sessionFile, newSession, "manual recovery resumes Pi's actual new-session transcript");
  const commands = readFileSync(join(root, "commands.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(commands.filter((command) => command.type === "prompt" && command.message === "safe fixture prompt").length, 1, "recovery never replays prompts");

  const unauthorized = await request("/api/v1/shutdown", "POST", {}, "bad-token");
  assert.equal(unauthorized.status, 401, "shutdown requires bridge authentication");
  const shutdownPid = snapshot.process.pid;
  writeFileSync(join(root, "hold-state"), "leave one RPC request pending during shutdown");
  writeFileSync(join(root, "hold-eof"), "also exercise confirmed forced exit during shutdown");
  const pendingState = request("/api/v1/session", "POST", { action: "get_state" });
  await waitFor(() => existsSync(join(root, "state-held")));
  const exited = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Agent Bridge did not exit after authenticated shutdown")), 15000);
    bridge.once("exit", () => { clearTimeout(timer); resolve(); });
  });
  const shutdown = await request("/api/v1/shutdown", "POST", {});
  assert.equal(shutdown.status, 202);
  assert.equal((await pendingState).status, 500, "shutdown rejects an outstanding RPC without stranding its HTTP request");
  await exited;
  assert.throws(() => process.kill(shutdownPid, 0), "shutdown confirms the child exited even when stdin EOF is ignored");
  bridge = null;
  console.log("Agent Bridge integration checks passed: standalone MCP/terminal attach and streaming, graceful-stop timeout ownership, direct/wrapped queueing, bounded crash recovery without replay, manual restart, concurrent session switching, RPC allowlist, secret-free logs, and authenticated shutdown with pending RPC/forced child exit.");
} catch (error) {
  const logPath = join(root, "local", "CloudTools", "logs", "agent-bridge.log");
  if (existsSync(logPath)) console.error(readFileSync(logPath, "utf8"));
  console.error(error);
  if (bridge) bridge.kill();
  process.exitCode = 1;
} finally {
  for (const child of clients) if (child.exitCode === null) child.kill();
  if (bridge) {
    bridge.kill();
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  catch (error) { console.error(`Could not remove temporary fixture ${root}: ${error.message}`); }
}
