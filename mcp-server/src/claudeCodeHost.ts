// Claude Code is a distinct runtime. This host never starts or owns Pi.
import { validateImages, claudeImageInput } from "./attachmentInput.js";
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer } from "node:http";
import { randomUUID, randomBytes } from "node:crypto";
import { readLines, EXPOSED_TOOLS } from "./claudeCodeProtocol.js";
import { mkdir, readFile, writeFile, rename, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MAX_TEXT = 250_000;
type Message = { role: string; text: string };
type ToolEvent = { id: string; tool: string; status: string };
type Session = { id: string; workspace: string; title: string; sessionId?: string; status: string; messages: Message[]; error?: string; deltas: number; partialText?: string; tools?: ToolEvent[] };
type Approval = { id: string; runId: string; session: string; tool: string; input: unknown; expires: number };
type Run = { id: string; gateToken: string; session: Session; child: ChildProcessWithoutNullStreams; cancel: boolean; result: boolean; streamText: string; assistantText: string; close: Promise<void> };

export function applyRecord(session: Session, run: Run, record: any) {
  if (!record || typeof record !== "object") throw new Error("Invalid Claude Code event");
  if (record.type === "system" && record.subtype === "init") {
    if (typeof record.session_id !== "string" || !/^[a-f0-9-]{36}$/i.test(record.session_id)) throw new Error("Invalid Claude Code session identity");
    if (session.sessionId && session.sessionId !== record.session_id) throw new Error("Claude Code resumed a different session; create a new conversation");
    if (!Array.isArray(record.tools) || record.tools.some((tool: unknown) => typeof tool !== "string" || !EXPOSED_TOOLS.has(tool.replace(/^mcp__cloudtools__/, "")) || !tool.startsWith("mcp__cloudtools__"))) throw new Error("Claude Code exposed unexpected tools; run stopped");
    session.sessionId = record.session_id;
  }
  if (record.type === "stream_event" && record.event?.type === "content_block_delta" && record.event.delta?.type === "text_delta") {
    const delta = record.event.delta.text;
    if (typeof delta === "string") {
      if (run.assistantText.length + run.streamText.length + delta.length > MAX_TEXT) session.error = "Output truncated at the transcript limit; transcript is incomplete";
      run.streamText = (run.streamText + delta).slice(0, Math.max(0, MAX_TEXT - run.assistantText.length)); session.deltas++;
    }
  }
  if (record.type === "assistant" && Array.isArray(record.message?.content)) {
    const text = record.message.content.filter((block: any) => block.type === "text").map((block: any) => block.text).join("\n");
    if (text) {
      if (run.assistantText.length + text.length > MAX_TEXT) session.error = "Output truncated at the transcript limit; transcript is incomplete";
      run.assistantText = (run.assistantText + (run.assistantText ? "\n" : "") + text).slice(0, MAX_TEXT); run.streamText = "";
    }
  }
  if (record.type === "result") {
    if (typeof record.is_error !== "boolean") throw new Error("Invalid Claude Code result status");
    if (run.result) throw new Error("Claude Code returned duplicate final results");
    run.result = true;
    if (!session.sessionId || record.session_id !== session.sessionId) throw new Error("Claude Code result session identity does not match this conversation");
    session.status = record.is_error ? "error" : "completed";
    if (record.is_error) session.error = "Claude Code returned an error. Check authentication, service availability, or denied tool operations.";
    if (typeof record.result === "string" && record.result) {
      if (record.result.length > MAX_TEXT) session.error = "Output truncated at the transcript limit; transcript is incomplete";
      if (!run.assistantText && !run.streamText) run.assistantText = record.result.slice(0, MAX_TEXT);
    }
  }
}

export async function terminate(child: { pid?: number; exitCode: number | null; signalCode?: NodeJS.Signals | null; kill: (signal?: NodeJS.Signals) => boolean }) {
  if (!child.pid || child.exitCode !== null || child.signalCode != null) return;
  // On Windows this handle is the per-run owner. TerminateProcess closes its
  // sole job handle, killing descendants without looking up/reusing a numeric PID.
  if (!child.kill("SIGTERM") && child.exitCode === null && child.signalCode == null) throw new Error("Could not stop the owned Claude Code process; outcome remains uncertain");
}

export async function startHost() {
  const location = path.dirname(fileURLToPath(import.meta.url));
  const data = process.env.CLOUDTOOLS_CLAUDE_DATA || path.join(process.env.LOCALAPPDATA || process.cwd(), "CloudTools", "claude-code");
  const profile = path.join(data, "cli-profile");
  await mkdir(profile, { recursive: true });
  // Use the app-owned CLI profile directory; this does not provide OS isolation.
  const cliEnv: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: profile, DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  delete cliEnv.CLOUDTOOLS_CLAUDE_GATE_TOKEN;
  const envNames = Object.keys(process.env).filter((key) => /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY))$/.test(key));
  const store = path.join(data, "conversations.json");
  const config = path.join(data, "runtime.json");
  let sessions: Session[] = [];
  let selected = "";
  let executable = process.env.CLOUDTOOLS_CLAUDE_CODE || "";
  try {
    if ((await stat(store)).size > 4 * 1024 * 1024) throw new Error("Store size limit");
    const document = JSON.parse(await readFile(store, "utf8"));
    const saved = Array.isArray(document) ? document : document.version === 1 ? document.sessions : null;
    if (!Array.isArray(saved) || saved.length > 100 || new Set(saved.map((s: Session) => s?.id)).size !== saved.length || saved.some((s: Session) => !s || typeof s.id !== "string" || typeof s.workspace !== "string" || !path.isAbsolute(s.workspace) || typeof s.title !== "string" || typeof s.status !== "string" || (s.sessionId !== undefined && !/^[a-f0-9-]{36}$/i.test(s.sessionId)) || (s.partialText !== undefined && (typeof s.partialText !== "string" || s.partialText.length > MAX_TEXT)) || !Array.isArray(s.messages) || s.messages.length > 202 || s.messages.some((m) => !m || !["user", "assistant"].includes(m.role) || typeof m.text !== "string") || s.messages.reduce((sum, m) => sum + m.text.length, 0) > 600000)) throw new Error();
    sessions = saved;
    selected = sessions.some((s) => s.id === document.selected) ? document.selected : sessions[0]?.id || "";
    for (const session of sessions) {
      session.tools = [];
      if (["running", "cancelling", "starting"].includes(session.status)) { session.status = "interrupted"; session.error = "The previous host stopped. Outcome unknown; prompt was not replayed."; }
      if (session.partialText) { session.messages.push({ role: "assistant", text: session.partialText }); delete session.partialText; }
    }
  } catch (error: any) { if (error.code !== "ENOENT") throw new Error("Claude Code conversation store is invalid; preserve it and recover manually."); }
  try { executable ||= JSON.parse(await readFile(config, "utf8")).executable || ""; } catch { /* App-owned configuration only. */ }
  if (!executable) {
    const candidates = [
      path.join(process.env.USERPROFILE || process.env.HOME || "", ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude"),
      ...((process.env.PATH || "").split(path.delimiter).filter(Boolean).map((entry) => path.join(entry, process.platform === "win32" ? "claude.exe" : "claude"))),
    ];
    for (const candidate of candidates) {
      try { if ((await stat(candidate)).isFile()) { executable = await realpath(candidate); break; } } catch { /* Native executable discovery never changes installations. */ }
    }
  }
  const captures = new Set<ChildProcessWithoutNullStreams>();
  function launch(args: string[], cwd: string) {
    const owner = process.env.CLOUDTOOLS_CLAUDE_OWNER;
    if (process.platform === "win32" && !owner) throw new Error("Claude Code requires the native Windows process owner; launch it through CloudTools");
    return spawn(owner || executable, owner ? ["--claude-code-process-owner", executable, ...args] : args, { env: cliEnv, cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  }
  let run: Run | undefined;
  let closing = false;
  let probeCache: any;
  const pending = new Map<string, { approval: Approval; resolve: (allow: boolean) => void; timer: NodeJS.Timeout }>();
  let saving = Promise.resolve();
  const persist = () => {
    const contents = JSON.stringify({ version: 1, selected, sessions });
    if (Buffer.byteLength(contents) > 4 * 1024 * 1024) throw new Error("Claude Code history reached its storage limit; the previous checkpoint is preserved");
    saving = saving.catch(() => {}).then(async () => {
      await writeFile(`${store}.tmp`, contents, { mode: 0o600 });
      await rename(`${store}.tmp`, store);
    });
    return saving;
  };
  const denyPending = () => { for (const item of pending.values()) { clearTimeout(item.timer); item.resolve(false); } pending.clear(); };
  const gate = createServer(async (req, res) => {
    const deny = () => { res.writeHead(403, { "content-type": "application/json" }); res.end('{"allowed":false}'); };
    let bytes = 0;
    const active = run;
    const currentToken = req.headers.authorization;
    if (req.method !== "POST" || !["/permission", "/tool-result"].includes(req.url || "") || req.headers.origin || req.headers.host !== `127.0.0.1:${address.port}` || !active || currentToken !== `Bearer ${active.gateToken}` || active.cancel || closing) { deny(); return; }
    try {
      let body = "";
      for await (const chunk of req) { bytes += Buffer.byteLength(chunk); if (bytes > 100000) throw new Error(); body += chunk; }
      if (run !== active || active.cancel || closing || pending.size >= 8) { deny(); return; }
      const value = JSON.parse(body);
      const tools = active.session.tools ||= [];
      if (req.url === "/tool-result") {
        const event = tools.find((t) => t.id === value.operationId && t.status === "allowed");
        if (!event) { deny(); return; }
        event.status = value.failed === true ? "failed" : "completed";
        res.writeHead(200, { "content-type": "application/json" }); res.end('{"recorded":true}'); return;
      }
      if (typeof value.tool !== "string" || !EXPOSED_TOOLS.has(value.tool) || typeof value.operationId !== "string" || tools.some((t) => t.id === value.operationId)) { deny(); return; }
      const event: ToolEvent = { id: value.operationId, tool: value.tool, status: "awaiting approval" };
      tools.push(event); if (tools.length > 50) tools.splice(0, tools.length - 50);
      const approval: Approval = { id: randomUUID(), runId: active.id, session: active.session.id, tool: value.tool, input: value.input, expires: Date.now() + 120000 };
      const allowed = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => { pending.delete(approval.id); resolve(false); }, 120000);
        pending.set(approval.id, { approval, resolve, timer });
        res.once("close", () => { const item = pending.get(approval.id); if (item) { clearTimeout(item.timer); pending.delete(approval.id); item.resolve(false); } });
      });
      const accepted = allowed && run === active && !active.cancel && !closing;
      event.status = accepted ? "allowed" : "denied";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ allowed: accepted }));
    } catch { if (!res.headersSent) deny(); }
  });
  gate.headersTimeout = 5000;
  gate.requestTimeout = 10000;
  gate.maxConnections = 16;
  await new Promise<void>((resolve) => gate.listen(0, "127.0.0.1", resolve));
  const address = gate.address() as { port: number };
  const gateUrl = `http://127.0.0.1:${address.port}/permission`;
  async function probe() {
    if (probeCache) return probeCache;
    if (!executable) return { installed: false, authenticated: false, error: "Select an official Claude Code executable. Claude Desktop is a different program." };
    const capture = (args: string[]) => new Promise<{ code: number | null; stdout: string }>((resolve) => {
      if (closing) { resolve({ code: -1, stdout: "" }); return; }
      const child = launch(args, data);
      captures.add(child); child.stdin.end(); child.stderr.resume();
      let stdout = "";
      child.stdout.on("data", (chunk) => { if (stdout.length < 100000) stdout += chunk; });
      const timer = setTimeout(() => { void terminate(child); }, 15000);
      child.on("error", () => { clearTimeout(timer); resolve({ code: -1, stdout: "" }); });
      child.on("close", (code) => { captures.delete(child); clearTimeout(timer); resolve({ code, stdout }); });
    });
    const version = await capture(["--version"]);
    if (version.code || !/Claude Code/.test(version.stdout)) return { installed: false, authenticated: false, error: "Executable could not be verified as Claude Code." };
    if (closing) throw new Error("Claude Code host is shutting down");
    const help = await capture(["--help"]);
    const required = ["--output-format", "--include-partial-messages", "--resume", "--tools", "--strict-mcp-config", "--setting-sources", "--disable-slash-commands", "--permission-mode", "--allowedTools", "--settings"];
    if (help.code || required.some((flag) => !help.stdout.includes(flag))) return { installed: true, authenticated: false, error: "This Claude Code version lacks required documented capabilities." };
    const auth = await capture(["auth", "status", "--json"]);
    let authenticated = false;
    try { authenticated = JSON.parse(auth.stdout).loggedIn === true; } catch { /* Never forward authentication output. */ }
    probeCache = { installed: true, version: version.stdout.trim().slice(0, 100), authenticated, streaming: true, imageInput: help.stdout.includes("--input-format") && help.stdout.includes("stream-json"), profile, inheritedAuthAvailable: envNames.length > 0, error: authenticated ? "" : "Authentication required in the CloudTools CLI profile. No user credentials were copied." };
    return probeCache;
  }
  const snapshot = () => ({ runtime: "claude-code", selected, sessions: sessions.map((s) => ({ ...s, partialText: undefined, messages: s.id === selected ? s.messages : [] })), running: !!run, pid: run?.child.pid || null, liveText: run ? [run.assistantText, run.streamText].filter(Boolean).join("\n") : "", approvals: [...pending.values()].map((v) => v.approval), installation: probeCache || { installed: !!executable }, profile });
  async function cancel() {
    if (!run) return;
    const active = run;
    active.cancel = true;
    active.session.status = "cancelling";
    denyPending();
    await terminate(active.child);
    await active.close;
  }
  async function command(action: string, input: any) {
    if (closing && action !== "shutdown") throw new Error("Claude Code host is shutting down");
    if (action === "snapshot") return snapshot();
    if (action === "probe") { probeCache = undefined; probeCache = await probe(); return snapshot(); }
    if (action === "configure") {
      if (run) throw new Error("Stop the active Claude Code run first");
      const file = await realpath(input.executable);
      if (!(await stat(file)).isFile() || (process.platform === "win32" && !file.toLowerCase().endsWith(".exe"))) throw new Error("Select a native Claude Code executable");
      executable = file; probeCache = undefined;
      const result = await probe(); probeCache = result;
      if (!result.installed) { executable = ""; throw new Error("Not a supported Claude Code executable"); }
      await writeFile(config, JSON.stringify({ executable }), { mode: 0o600 });
      return snapshot();
    }
    if (action === "create") {
      if (run) throw new Error("Stop the active Claude Code run first");
      if (sessions.length >= 100) throw new Error("Limit: 100 conversations; retain history and use a new dedicated data directory");
      const workspace = await realpath(input.workspace);
      if (!(await stat(workspace)).isDirectory()) throw new Error("Workspace must be an existing directory");
      const session: Session = { id: randomUUID(), workspace, title: "New Claude Code conversation", status: "ready", messages: [], deltas: 0 };
      sessions.unshift(session); selected = session.id; await persist(); return snapshot();
    }
    if (action === "select") {
      if (run) throw new Error("Stop the active Claude Code run before selecting another session");
      if (!sessions.some((s) => s.id === input.id)) throw new Error("Unknown Claude Code conversation");
      selected = input.id; await persist(); return snapshot();
    }
    if (action === "approve") {
      const item = pending.get(input.id);
      if (!item || !run || item.approval.runId !== run.id || item.approval.expires < Date.now()) throw new Error("Permission request expired or belongs to another run");
      clearTimeout(item.timer); pending.delete(input.id); item.resolve(input.allow === true); return snapshot();
    }
    if (action === "cancel") { await cancel(); return snapshot(); }
    if (action === "send") {
      if (run) throw new Error("A Claude Code run is already active");
      const session = sessions.find((s) => s.id === selected);
      const images = validateImages(input.images);
      if (!session || typeof input.message !== "string" || (!input.message.trim() && !images.length) || input.message.length > 100000) throw new Error("Select a workspace and enter text or a validated image, with at most 100,000 text characters");
      if (input.expectedSession !== undefined && input.expectedSession !== session.id) throw new Error("Claude Code attachment conversation changed");
      if (session.messages.length && !session.sessionId) throw new Error("This conversation has an uncertain outcome without a resumable CLI session; create a new conversation");
      if (session.messages.length >= 200 || session.messages.reduce((total, message) => total + message.text.length, 0) > 250000) throw new Error("This Claude Code conversation reached its history limit; start a new conversation");
      if (await realpath(session.workspace) !== session.workspace || !(await stat(session.workspace)).isDirectory()) throw new Error("The session workspace changed; create a new conversation");
      const installed = await probe();
      if (closing) throw new Error("Claude Code host is shutting down");
      if (!installed.installed || !installed.authenticated) throw new Error(installed.error || "Claude Code authentication required");
      if (images.length && !installed.imageInput) throw new Error("This Claude Code CLI does not support documented stream-json image input");
      const server = path.join(location, "index.mjs");
      const proxy = path.join(location, "claudeCodeMcpProxy.mjs");
      const token = randomBytes(32).toString("hex"); // Rotated for every run; old proxies cannot request new approvals.
      const mcp = { mcpServers: { cloudtools: { command: process.execPath, args: [proxy, server, session.workspace], env: { CLOUDTOOLS_CLAUDE_GATE: gateUrl, CLOUDTOOLS_CLAUDE_GATE_TOKEN: token } } } };
      const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--tools", "", "--strict-mcp-config", "--mcp-config", JSON.stringify(mcp), "--setting-sources", "", "--disable-slash-commands", "--permission-mode", "default", "--allowedTools", "mcp__cloudtools__*", "--settings", JSON.stringify({ disableAllHooks: true }), "--append-system-prompt", "You are Claude Code in CloudTools Pi Chats. Use only the provided CloudTools MCP tools, with the selected workspace. Every operation requires a user decision. Do not try alternate tools after denial. Pi task delegation is unavailable; status tools are read-only."];
      if (images.length) args.push("--input-format", "stream-json");
      if (session.sessionId) args.push("--resume", session.sessionId);
      session.messages.push({ role: "user", text: input.message });
      if (session.messages.length === 1) session.title = input.message.slice(0, 70);
      session.status = "starting"; session.error = ""; session.deltas = 0; session.tools = [];
      await persist();
      if (closing) { session.status = "interrupted"; session.error = "Host closed before process startup; prompt was not replayed"; await persist(); throw new Error(session.error); }
      const child = launch(args, session.workspace);
      let closeResolve!: () => void;
      const active: Run = { id: randomUUID(), gateToken: token, session, child, cancel: false, result: false, streamText: "", assistantText: "", close: new Promise((resolve) => { closeResolve = resolve; }) };
      run = active;
      session.status = "running";
      const invalidOutput = () => { session.error ||= "Claude Code returned invalid or oversized structured output; run stopped"; void terminate(child); };
      readLines(child.stdout, 2_000_000, (line) => {
        try {
          const record = JSON.parse(line);
          applyRecord(session, active, record);
          if (record.type === "system" && record.subtype === "init") void persist().catch(() => { session.error = "Could not checkpoint Claude Code session identity"; });
        } catch (error) {
          session.error = error instanceof SyntaxError ? "Claude Code returned invalid structured output" : error instanceof Error ? error.message : "Invalid Claude Code event";
          void terminate(child);
        }
      }, invalidOutput);
      child.stderr.on("data", () => { /* Drain but never log/forward raw stderr, URLs or auth material. */ });
      child.on("error", () => { session.status = "error"; session.error = "Claude Code process could not start"; });
      const deadline = setTimeout(() => { session.error = "Run exceeded the ten-minute deadline"; void cancel(); }, 600000);
      const checkpoint = setInterval(() => {
        const partial = [active.assistantText, active.streamText].filter(Boolean).join("\n");
        if (partial !== session.partialText || session.tools?.length) {
          session.partialText = partial;
          void persist().catch(() => { session.error = "Could not checkpoint partial output"; });
        }
      }, 1000);
      child.on("close", (code) => {
        void (async () => {
          clearTimeout(deadline); clearInterval(checkpoint); denyPending();
          const text = [active.assistantText, active.streamText].filter(Boolean).join("\n");
          if (text) session.messages.push({ role: "assistant", text });
          delete session.partialText;
          if (active.cancel) session.status = "cancelled";
          else if (!active.result || code !== 0) { session.status = "error"; session.error ||= `Claude Code exited (${code ?? "unknown"}) without successful completion. Outcome may be partial; prompt was not replayed.`; }
          else if (session.error) session.status = "error";
          for (const event of session.tools || []) if (["allowed", "awaiting approval"].includes(event.status)) event.status = active.cancel ? "cancelled" : "outcome unknown";
          try { await persist(); } catch { session.status = "error"; session.error = "Could not save Claude Code history; retain this window's transcript"; }
          if (run === active) run = undefined;
          closeResolve();
        })();
      });
      child.stdin.on("error", () => {});
      child.stdin.end(images.length ? claudeImageInput(input.message, images) : input.message);
      return snapshot();
    }
    if (action === "shutdown") return shutdown();
    throw new Error("Unsupported Claude Code command");
  }
  let shutdownTask: Promise<{ stopped: boolean }> | undefined;
  const shutdown = () => shutdownTask ||= (async () => {
    closing = true;
    await Promise.all([...captures].map(terminate));
    await cancel(); denyPending();
    await saving;
    gate.closeAllConnections();
    await new Promise<void>((resolve) => gate.close(() => resolve()));
    return { stopped: true };
  })();
  // Recover checkpoints durably before accepting another command.
  if (sessions.length) await persist();
  // Serialize mutations; EOF closes admission immediately even during a probe.
  let chain = Promise.resolve();
  readLines(process.stdin, 6 * 1024 * 1024, (line) => {
    chain = chain.then(async () => {
      let request: any;
      try {
        request = JSON.parse(line);
        if (typeof request.id !== "string" && typeof request.id !== "number") throw new Error("Invalid Claude Code request identity");
        const result = await command(request.action, request.input || {});
        process.stdout.write(`${JSON.stringify({ id: request.id, result })}\n`);
        if (request.action === "shutdown") process.exit(0);
      } catch (error) {
        // Only our static errors are returned. No CLI stderr/auth payload is included.
        const message = error instanceof Error && !/ENOENT|EACCES|EPERM/.test(error.message) ? error.message : "Claude Code file or process operation failed";
        process.stdout.write(`${JSON.stringify({ id: request?.id, error: message })}\n`);
      }
    });
  }, () => { closing = true; void shutdown().finally(() => process.exit(1)); }, () => { closing = true; void shutdown().finally(() => process.exit(0)); });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  startHost().catch(() => { process.stderr.write("Claude Code host failed to initialize\n"); process.exit(1); });
}
