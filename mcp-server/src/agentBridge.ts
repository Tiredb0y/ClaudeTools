import { validateImages } from "./attachmentInput.js";
import { stopOwnedChild, PI_STOP_GRACE_MS, PI_STOP_FORCE_MS, FCC_STOP_GRACE_MS, FCC_STOP_FORCE_MS } from "./processLifecycle.js";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

interface BridgeStateFile {
  pid: number;
  port: number;
  token: string;
  startedAt: number;
  ownerId?: string;
}

interface RpcRecord {
  id?: string | number;
  type?: string;
  command?: string;
  success?: boolean;
  data?: any;
  event?: string;
  [key: string]: any;
}

const APP_DIR = path.join(process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local"), "CloudTools");
const STATE_PATH = path.join(APP_DIR, "agent-bridge.json");
const LOG_DIR = path.join(APP_DIR, "logs");
const LOG_PATH = path.join(LOG_DIR, "agent-bridge.log");
const FCC_PORT = Number(process.env.FCC_PORT || 8082);
const BRIDGE_PORT = Number(process.env.CLOUDTOOLS_BRIDGE_PORT || 43127);
const MAX_EVENTS = 1000;
const RPC_COMMANDS = new Set([
  "get_available_models", "get_available_thinking_levels", "get_commands", "get_session_stats",
  "set_model", "set_thinking_level", "set_session_name", "set_auto_compaction", "set_auto_retry",
  "compact", "clone", "get_entries", "get_state", "get_messages", "prompt", "abort",
]);

function configuredSessionRoot(): string {
  const appConfig = path.join(process.env.PI_CHATS_HOME || path.join(process.env.APPDATA || path.join(homedir(), "AppData", "Roaming"), "Pi Chats"), "config.json");
  let config: Record<string, unknown> = {};
  try { config = JSON.parse(readFileSync(appConfig, "utf8")) as Record<string, unknown>; } catch { /* optional legacy configuration */ }
  const expand = (value: string) => value.replace(/^~(?=$|[\\/])/, homedir()).replace(/%([^%]+)%/g, (_m, key: string) => process.env[key] || `%${key}%`);
  const agentDir = typeof config.agentDir === "string" && config.agentDir ? expand(config.agentDir) : process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent");
  let settings: Record<string, unknown> = {};
  try { settings = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8")) as Record<string, unknown>; } catch { /* optional Pi settings */ }
  const configured = (typeof config.sessionDir === "string" && config.sessionDir) || process.env.PI_CODING_AGENT_SESSION_DIR || (typeof settings.sessionDir === "string" && settings.sessionDir) || path.join(agentDir, "sessions");
  return path.resolve(expand(configured));
}

function validateChatTarget(file: unknown, cwd: unknown): { file: string | null; cwd: string } {
  if (typeof cwd !== "string" || !cwd.trim()) throw new Error("A project directory is required");
  const realCwd = realpathSync(cwd);
  if (!statSync(realCwd).isDirectory()) throw new Error("Project path must be a directory");
  if (file === null || file === undefined || file === "") return { file: null, cwd: realCwd };
  if (typeof file !== "string" || file.length > 32768) throw new Error("Invalid Pi session path");
  const root = realpathSync(configuredSessionRoot());
  const candidate = path.resolve(file);
  const info = lstatSync(candidate);
  if (info.isSymbolicLink()) throw new Error("Symbolic-link sessions are not supported");
  const realFile = realpathSync(candidate);
  // Rust canonical paths carry \\?\ on Windows, while Node may return a plain
  // drive path. Compare the same path representation before enforcing containment.
  const relative = path.relative(path.toNamespacedPath(root), path.toNamespacedPath(realFile));
  if (relative.startsWith("..") || path.isAbsolute(relative) || path.extname(realFile).toLowerCase() !== ".jsonl" || !statSync(realFile).isFile()) {
    throw new Error("Session file is outside the configured Pi session directory");
  }
  return { file: realFile, cwd: realCwd };
}

function configuredAgentDir(): string {
  const configPath = path.join(process.env.PI_CHATS_HOME || path.join(process.env.APPDATA || path.join(homedir(), "AppData", "Roaming"), "Pi Chats"), "config.json");
  let config: Record<string, unknown> = {};
  try { config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>; } catch { /* optional config */ }
  const configured = typeof config.agentDir === "string" && config.agentDir ? config.agentDir : process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent");
  return path.resolve(configured.replace(/^~(?=$|[\\/])/, homedir()).replace(/%([^%]+)%/g, (_match, key: string) => process.env[key] || `%${key}%`));
}

function configuredNodePath(): string {
  const configPath = path.join(process.env.PI_CHATS_HOME || path.join(process.env.APPDATA || path.join(homedir(), "AppData", "Roaming"), "Pi Chats"), "config.json");
  let config: Record<string, unknown> = {};
  try { config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>; } catch { /* optional config */ }
  const configured = typeof config.nodePath === "string" && config.nodePath ? config.nodePath : "";
  const candidates = [configured, path.join(process.env.LOCALAPPDATA || "", "pi-node", "current", "node.exe"), path.join(process.env.APPDATA || "", "npm", "node.exe")];
  return candidates.find((candidate) => candidate && existsSync(candidate)) || (process.platform === "win32" ? "node.exe" : "node");
}

interface PiLaunchTarget { executable: string; prefix: string[]; agentDir: string; fcc: boolean }

function findOnPath(name: string): string | null {
  const extensions = process.platform === "win32" ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  for (const folder of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = path.join(folder, name.toLowerCase().endsWith(extension.toLowerCase()) ? name : name + extension);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function piLaunchTarget(mode: "auto" | "pi" | "fcc" = "auto"): PiLaunchTarget {
  const agentDir = configuredAgentDir();
  const explicitFcc = process.env.FCC_PI_EXECUTABLE;
  if (mode === "fcc") {
    const executable = explicitFcc || (existsSync(path.join(homedir(), ".local", "bin", "fcc-pi.exe")) ? path.join(homedir(), ".local", "bin", "fcc-pi.exe") : findOnPath("fcc-pi"));
    if (!executable) throw new Error("Existing FCC executable was not found; Pi Normal will not be substituted");
    return { executable, prefix: [], agentDir, fcc: true };
  }
  if (mode === "auto" && explicitFcc) return { executable: explicitFcc, prefix: [], agentDir, fcc: true };
  const launchers = [
    path.join(agentDir, "bin", "pi-launcher.js"),
    ...[process.env.APPDATA, process.env.LOCALAPPDATA].filter(Boolean).map((base) => path.join(base!, "npm", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js")),
    ...[process.env.APPDATA, process.env.LOCALAPPDATA].filter(Boolean).map((base) => path.join(base!, "npm", "node_modules", "@mariozechner", "pi-coding-agent", "dist", "cli.js")),
  ];
  const launcher = launchers.find(existsSync);
  if (launcher) return { executable: configuredNodePath(), prefix: [launcher], agentDir, fcc: false };
  const fcc = existsSync(path.join(homedir(), ".local", "bin", "fcc-pi.exe"))
    ? path.join(homedir(), ".local", "bin", "fcc-pi.exe") : findOnPath("fcc-pi");
  if (mode === "auto" && fcc) return { executable: fcc, prefix: [], agentDir, fcc: true };
  throw new Error("Pi RPC executable was not found. Install or repair Pi from Settings > Pi installation manager.");
}

function redactLogValue(value: unknown, key = ""): unknown {
  if (/token|secret|password|credential|api.?key|prompt|content|output|stderr|authorization|error|message/i.test(key)) return "[REDACTED]";
  if (typeof value === "string") return value
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+/gi, "Bearer [REDACTED]")
    .replace(/((?:api[-_]?key|token|secret|password)\s*[=:]\s*)[^\s,;]+/gi, "$1[REDACTED]")
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED]@");
  if (Array.isArray(value)) return value.map((item) => redactLogValue(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, item]) => [name, redactLogValue(item, name)]));
  }
  return value;
}

function log(level: string, message: string, data?: unknown): void {
  mkdirSync(LOG_DIR, { recursive: true });
  const safeMessage = String(redactLogValue(message));
  const suffix = data === undefined ? "" : ` ${JSON.stringify(redactLogValue(data))}`;
  appendFileSync(LOG_PATH, `${new Date().toISOString()} [${level}] ${safeMessage}${suffix}\n`, "utf8");
}

function readStateFile(): BridgeStateFile | null {
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf8")) as BridgeStateFile;
  } catch {
    return null;
  }
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function allowedOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  return /^(https?:\/\/(localhost|127\.0\.0\.1):(1420|5173|5174)|tauri:\/\/localhost|http:\/\/tauri\.localhost)$/i.test(origin);
}

async function readBody(req: IncomingMessage): Promise<any> {
  let raw = "";
  for await (const part of req) {
    raw += part.toString();
    if (raw.length > 6 * 1024 * 1024) throw new Error("Request body exceeds 6 MiB");
  }
  return raw ? JSON.parse(raw) : {};
}

function fccServerExecutable(): string {
  const candidate = path.join(homedir(), ".local", "bin", "fcc-server.exe");
  return existsSync(candidate) ? candidate : "fcc-server";
}

function fccPiExecutable(): string {
  const candidate = path.join(homedir(), ".local", "bin", "fcc-pi.exe");
  return existsSync(candidate) ? candidate : "fcc-pi";
}

async function waitForHttp(url: string, timeoutMs: number, stopped: () => boolean = () => false): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !stopped()) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.ok && !stopped()) return true;
    } catch {
      // service not ready yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

class AgentBridge {
  private readonly token: string;
  private readonly server = createServer((req, res) => void this.handle(req, res));
  private pi: ChildProcess | null = null;
  private ownedFcc: ChildProcess | null = null;
  private fccOwnership: "external" | "owned" | "unavailable" = "unavailable";
  private readonly ownerId = process.env.CLOUDTOOLS_BRIDGE_OWNER_ID;
  private inputBuffer = "";
  private initializationTask: Promise<void> | null = null;
  private stoppingPi: ChildProcess | null = null;
  private readonly pending = new Map<string | number, { resolve: (value: RpcRecord) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private readonly events: Array<{ id: number; at: string; record: RpcRecord }> = [];
  private nextEventId = 1;
  private readonly subscribers = new Set<ServerResponse>();
  private piState: Record<string, any> = { isStreaming: false, isCompacting: false };
  private messages: any[] = [];
  private initStatus: "starting" | "ready" | "error" = "starting";
  private initError = "";
  private workspacePath = "";
  private activeSessionFile: string | null = null;
  private requestedSessionFile: string | null = null;
  private requestedWorkspacePath = "";
  private switchingSession = false;
  private shuttingDown = false;
  private shutdownTask: Promise<void> | null = null;
  private recoveryAttempts = 0;
  private recoveryTask: Promise<void> | null = null;
  private readonly maxRecoveryAttempts = 3;
  private processStartedAt = 0;
  private readonly tokenFromState: string;
  private runtimeMode: "auto" | "pi" | "fcc" = "auto";
  private activeRuntime: "pi" | "fcc" | null = null;
  private activeLaunchTarget: PiLaunchTarget | null = null;

  constructor(token: string) {
    this.token = token;
    this.tokenFromState = token;
    this.server.on("clientError", (_err, socket) => socket.destroy());
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(BRIDGE_PORT, "127.0.0.1", () => {
        this.server.removeAllListeners("error");
        resolve();
      });
    });

    const state: BridgeStateFile = { pid: process.pid, port: BRIDGE_PORT, token: this.token, startedAt: Date.now(), ownerId: this.ownerId };
    writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
    log("INFO", "Agent Bridge listening", { port: BRIDGE_PORT, pid: process.pid });

    void this.initialize().catch(() => {
      if (this.shuttingDown) return;
      this.initStatus = "starting";
      this.initError = "Pi initialization failed; automatic recovery is starting";
      log("ERROR", "Agent Bridge Pi initialization failed");
      this.publish({ type: "bridge_error", message: this.initError });
      void this.scheduleRecovery();
    });
  }

  private async initialize(): Promise<void> {
    if (this.initializationTask) return this.initializationTask;
    this.initializationTask = this.initializePi();
    try { await this.initializationTask; }
    finally { this.initializationTask = null; }
  }

  private async initializePi(): Promise<void> {
    if (this.shuttingDown) throw new Error("Agent Bridge is shutting down");
    const target = piLaunchTarget(this.runtimeMode);
    const healthUrl = `http://127.0.0.1:${FCC_PORT}/health`;
    if (target.fcc) {
      let fccReady = await waitForHttp(healthUrl, 1500, () => this.shuttingDown);
      if (this.shuttingDown) throw new Error("Agent Bridge is shutting down");
      if (fccReady) this.fccOwnership = this.ownedFcc ? "owned" : "external";
      if (!fccReady) {
        // Preserve a running owned service on a transient health failure; never spawn a duplicate.
        if (this.ownedFcc && this.ownedFcc.exitCode === null && this.ownedFcc.signalCode === null) {
          throw new Error("Owned FCC service is not healthy; reconnect without starting a duplicate service");
        }
        const exe = fccServerExecutable();
        log("INFO", "FCC service unavailable; starting an owned FCC server", { executable: exe, port: FCC_PORT });
        const child = spawn(exe, [], { windowsHide: true, stdio: "ignore" });
        this.ownedFcc = child;
        this.fccOwnership = "owned";
        child.once("error", () => {
          log("ERROR", "Could not launch owned FCC server");
          if (this.ownedFcc === child) { this.ownedFcc = null; this.fccOwnership = "unavailable"; }
        });
        child.once("exit", () => {
          if (this.ownedFcc === child) { this.ownedFcc = null; this.fccOwnership = "unavailable"; }
        });
        fccReady = await waitForHttp(healthUrl, 30000, () => this.shuttingDown || this.ownedFcc !== child);
        if (!fccReady && this.ownedFcc === child && !this.shuttingDown) {
          await stopOwnedChild(child, FCC_STOP_GRACE_MS, FCC_STOP_FORCE_MS);
          if (this.ownedFcc === child) this.ownedFcc = null;
          this.fccOwnership = "unavailable";
        }
      }
      if (!fccReady) throw new Error(`FCC did not become healthy at ${healthUrl}; existing FCC configuration was not modified`);
    }

    if (this.shuttingDown) throw new Error("Agent Bridge is shutting down");
    if (this.pi && this.pi.exitCode === null) {
      this.initStatus = "ready";
      return;
    }

    const exe = target.executable;
    const cwd = this.requestedWorkspacePath || process.env.CLOUDTOOLS_WORKSPACE || process.env.USERPROFILE || process.cwd();
    this.workspacePath = cwd;
    this.activeSessionFile = this.requestedSessionFile;
    this.processStartedAt = Date.now();
    // Keep one RPC child as the sole owner shared by CloudTools, MCP, and the terminal.
    // Explicit Pi Chats switching replaces that child instead of spawning a parallel Pi.
    const args = target.prefix.concat(this.activeSessionFile
      ? ["--mode", "rpc", "--session", this.activeSessionFile]
      : ["--mode", "rpc", "--session-dir", configuredSessionRoot()]);
    if (target.fcc) args.splice(0, args.length, ...(this.activeSessionFile
      ? ["--mode", "rpc", "--session", this.activeSessionFile]
      : ["--mode", "rpc", "--session-dir", configuredSessionRoot()]));
    const child = spawn(target.executable, args, {
      cwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...(target.fcc ? {} : { PI_CODING_AGENT_DIR: target.agentDir }) },
    });
    this.inputBuffer = "";
    this.pi = child;
    this.activeRuntime = target.fcc ? "fcc" : "pi";
    this.activeLaunchTarget = target;
    child.stdout?.setEncoding("utf8");
    child.stderr?.on("data", () => { /* Drain provider/process output; never retain or persist raw stderr. */ });
    child.stdout?.on("data", (chunk: string) => { if (this.pi === child) this.consumeStdout(chunk); });
    child.once("error", (error) => {
      if (this.pi !== child) return;
      const code = (error as NodeJS.ErrnoException).code || "process error";
      this.initStatus = "error";
      this.initError = `Pi failed to start (${code})`;
      log("ERROR", "Pi RPC process failed to start", { code });
      this.publish({ type: "bridge_error", message: this.initError });
      this.handlePiExit(child, null, null);
    });
    child.once("exit", (code, signal) => this.handlePiExit(child, code, signal));

    const deadline = Date.now() + 45000;
    let state: RpcRecord | null = null;
    while (Date.now() < deadline) {
      if (!this.pi || this.pi.exitCode !== null) {
        throw new Error(`Pi exited during startup (code ${this.pi?.exitCode ?? "unknown"})`);
      }
      try {
        state = await this.rpc("get_state", {}, 2500);
        if (state.success) break;
      } catch {
        // Pi startup may take several seconds while it loads existing settings.
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!state?.success) {
      await this.stopPiForSwitch();
      throw new Error("Pi RPC did not become ready before the 45-second startup deadline");
    }
    if (this.shuttingDown) throw new Error("Agent Bridge is shutting down");
    this.piState = state.data || {};
    // Pi chooses the filename for new sessions. Keep that exact transcript on
    // recovery/restart instead of silently creating a fresh conversation.
    if (typeof this.piState.sessionFile === "string" && this.piState.sessionFile) {
      this.activeSessionFile = this.piState.sessionFile;
      this.requestedSessionFile = this.piState.sessionFile;
    }
    this.initStatus = "ready";
    this.initError = "";
    log("INFO", "Shared Pi RPC session ready", {
      pid: this.pi?.pid,
      sessionId: this.piState.sessionId,
      sessionFile: this.piState.sessionFile,
      model: this.piState.model?.id,
      cwd,
    });
    this.publish({ type: "bridge_ready", state: this.piState });
    await this.refreshMessages();
  }

  private handlePiExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.pi !== child) return; // switched/stopped intentionally; never overlap RPC children
    this.pi = null;
    this.piState = { ...this.piState, isStreaming: false, isCompacting: false };
    for (const [id, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      this.pending.delete(id);
      waiter.reject(new Error("Pi RPC process exited; request was not replayed"));
    }
    log("WARN", "Pi RPC process exited", { code, signal });
    this.publish({ type: "process_exit", code, signal });
    if (this.shuttingDown || this.switchingSession || this.stoppingPi === child) return;
    this.initStatus = "starting";
    this.initError = `Pi exited unexpectedly (code ${code ?? "unknown"}${signal ? `, ${signal}` : ""}); attempting recovery`;
    this.publish({ type: "pi_recovery_start", message: this.initError });
    void this.scheduleRecovery();
  }

  private scheduleRecovery(): Promise<void> {
    if (this.recoveryTask) return this.recoveryTask;
    this.recoveryTask = (async () => {
      for (let attempt = 1; attempt <= this.maxRecoveryAttempts; attempt++) {
        this.recoveryAttempts = attempt;
        const backoffMs = 500 * 2 ** (attempt - 1);
        this.initStatus = "starting";
        this.initError = `Pi recovery attempt ${attempt}/${this.maxRecoveryAttempts} scheduled`;
        this.publish({ type: "pi_recovery_attempt", attempt, maxAttempts: this.maxRecoveryAttempts, backoffMs });
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        if (this.shuttingDown || this.switchingSession) return;
        try {
          await this.initialize();
          this.recoveryAttempts = 0;
          this.initError = "";
          this.publish({ type: "pi_recovery_succeeded", attempt, state: this.piState });
          return;
        } catch {
          this.initError = `Pi recovery attempt ${attempt}/${this.maxRecoveryAttempts} failed`;
          log("WARN", "Pi automatic recovery attempt failed", { attempt, maxAttempts: this.maxRecoveryAttempts });
        }
      }
      this.initStatus = "error";
      this.initError = "Automatic Pi recovery exhausted; use Restart Pi to try again";
      this.publish({ type: "pi_recovery_failed", attempts: this.maxRecoveryAttempts, message: this.initError });
    })().finally(() => { this.recoveryTask = null; });
    return this.recoveryTask;
  }

  private async restartPi(): Promise<Record<string, unknown>> {
    if (this.switchingSession) throw new Error("A Pi session switch is already in progress");
    if (this.recoveryTask) await this.recoveryTask;
    if (this.initializationTask) await this.initializationTask.catch(() => {});
    if (this.switchingSession || this.shuttingDown) throw new Error("A Pi lifecycle operation is already in progress");
    if (this.initStatus === "ready" && this.piState.isStreaming) throw new Error("Wait for the active Pi response to finish or abort it before restarting");
    if (this.initStatus === "ready" && this.piState.isCompacting) throw new Error("Wait for compaction to finish before restarting");
    this.switchingSession = true;
    this.initStatus = "starting";
    this.initError = "Pi restart requested";
    this.recoveryAttempts = 0;
    this.publish({ type: "pi_restart_requested" });
    try {
      await this.stopPiForSwitch();
      await this.initialize();
      this.publish({ type: "pi_restart_succeeded", state: this.piState });
      return { status: this.initStatus, state: this.piState, workspacePath: this.workspacePath, process: this.pi?.pid || null };
    } catch {
      this.initStatus = "error";
      this.initError = "Manual Pi restart failed; check the configured Pi executable and provider settings";
      this.publish({ type: "pi_restart_failed", message: this.initError });
      throw new Error(this.initError);
    } finally { this.switchingSession = false; }
  }

  private async stopPiForSwitch(): Promise<void> {
    const child = this.pi;
    if (!child) return;
    this.stoppingPi = child;
    for (const [id, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      this.pending.delete(id);
      waiter.reject(new Error("Pi RPC session switched"));
    }
    await stopOwnedChild(child, PI_STOP_GRACE_MS, PI_STOP_FORCE_MS);
    if (this.pi === child) this.pi = null;
    this.stoppingPi = null;
    this.inputBuffer = "";
  }

  private async connectChat(file: unknown, cwd: unknown, force = false, runtime: unknown = "auto"): Promise<Record<string, unknown>> {
    if (runtime !== "auto" && runtime !== "pi" && runtime !== "fcc") throw new Error("Unsupported Pi runtime");
    // Resolve before stopping the current child. A missing requested runtime never causes fallback.
    piLaunchTarget(runtime);
    if (this.switchingSession) throw new Error("A Pi session switch is already in progress");
    if (this.recoveryTask) await this.recoveryTask;
    if (this.initializationTask) await this.initializationTask.catch(() => {});
    if (this.switchingSession || this.shuttingDown) throw new Error("A Pi lifecycle operation is already in progress");
    const target = validateChatTarget(file, cwd);
    this.switchingSession = true;
    let replacing = false;
    try {
    // Claim the lifecycle lock before awaiting RPC.
    if (this.pi && this.initStatus === "ready") {
      try {
        const current = await this.rpc("get_state", {}, 5000);
        if (current.success) this.piState = current.data || {};
      } catch { /* existing status is checked again during initialization */ }
    }
    if (this.piState.isStreaming || this.piState.isCompacting) throw new Error("Wait for the current Pi operation to finish before switching conversations");
    if (!force && (runtime === "auto" || this.activeRuntime === runtime) && this.activeSessionFile === target.file && this.workspacePath === target.cwd && this.pi && this.pi.exitCode === null) {
      this.runtimeMode = runtime; // Recovery retains the explicitly selected runtime even when reusing its child.
      return { reused: true, file: target.file, workspacePath: this.workspacePath, state: this.piState };
    }
    replacing = true;
    this.initStatus = "starting";
    this.initError = "";
    this.publish({ type: "session_switch_start", sessionFile: target.file, workspacePath: target.cwd });
      await this.stopPiForSwitch();
      this.runtimeMode = runtime;
      this.requestedSessionFile = target.file;
      this.requestedWorkspacePath = target.cwd;
      await this.initialize();
      if ((this.initStatus as string) !== "ready") throw new Error(this.initError || "Pi session did not become ready");
      return { reused: false, file: target.file, workspacePath: this.workspacePath, state: this.piState };
    } catch (error) {
      if (replacing) {
        this.initStatus = "error";
        this.initError = error instanceof Error ? error.message : String(error);
        this.publish({ type: "session_switch_error", message: this.initError });
      }
      throw error;
    } finally { this.switchingSession = false; }
  }

  private consumeStdout(chunk: string): void {
    this.inputBuffer += chunk;
    let newline = this.inputBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.inputBuffer.slice(0, newline).replace(/\r$/, "");
      this.inputBuffer = this.inputBuffer.slice(newline + 1);
      if (line.trim()) {
        try {
          const record = JSON.parse(line) as RpcRecord;
          this.publish(record);
          if (record.type === "response" && record.id !== undefined) {
            const waiter = this.pending.get(record.id);
            if (waiter) {
              clearTimeout(waiter.timer);
              this.pending.delete(record.id);
              waiter.resolve(record);
            }
            if (record.command === "get_state" && record.success) {
              this.piState = record.data || {};
              if (typeof this.piState.sessionFile === "string" && this.piState.sessionFile) {
                this.activeSessionFile = this.piState.sessionFile;
                this.requestedSessionFile = this.piState.sessionFile;
              }
            }
            if (record.command === "get_messages" && record.success) this.messages = record.data?.messages || [];
          }
          const eventName = record.type === "event" ? record.event : record.type;
          if (eventName === "agent_start") this.piState = { ...this.piState, isStreaming: true };
          if (eventName === "agent_settled") this.piState = { ...this.piState, isStreaming: false };
          if (eventName === "auto_compaction_start") this.piState = { ...this.piState, isCompacting: true };
          if (eventName === "auto_compaction_end") this.piState = { ...this.piState, isCompacting: false };
          if (eventName === "session_start") this.piState = { ...this.piState, sessionId: record.sessionId || this.piState.sessionId };
        } catch {
          log("WARN", "Ignoring non-JSON stdout from fcc-pi", { byteLength: Buffer.byteLength(line) });
        }
      }
      newline = this.inputBuffer.indexOf("\n");
    }
  }

  private publish(record: RpcRecord): void {
    const event = { id: this.nextEventId++, at: new Date().toISOString(), record };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    const frame = `id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const response of this.subscribers) {
      try {
        response.write(frame);
      } catch {
        this.subscribers.delete(response);
      }
    }
  }

  private async rpc(command: string, fields: Record<string, unknown> = {}, timeoutMs = 15000): Promise<RpcRecord> {
    if (this.shuttingDown) throw new Error("Agent Bridge is shutting down");
    if (!this.pi || this.pi.exitCode !== null || !this.pi.stdin) throw new Error("Shared fcc-pi session is not running");
    const id = `ct-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const record = { id, type: command, ...fields };
    return new Promise<RpcRecord>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Pi RPC '${command}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.pi!.stdin!.write(JSON.stringify(record) + "\n", (error) => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(error);
        }
      });
    });
  }

  private async refreshMessages(): Promise<void> {
    try {
      const response = await this.rpc("get_messages", {}, 10000);
      if (response.success) this.messages = response.data?.messages || [];
    } catch (error) {
      log("WARN", "Could not refresh Pi conversation", { error: String(error) });
    }
  }

  private async stateSnapshot(): Promise<Record<string, unknown>> {
    if (this.initStatus === "ready") {
      try {
        const [state, messages] = await Promise.all([
          this.rpc("get_state", {}, 5000),
          this.rpc("get_messages", {}, 8000),
        ]);
        if (state.success) this.piState = state.data || {};
        if (messages.success) this.messages = messages.data?.messages || [];
      } catch (error) {
        log("WARN", "State refresh failed", { error: String(error) });
      }
    }
    return {
      status: this.initStatus,
      runtime: this.activeRuntime,
      bridgeStatus: "ready",
      bridgePort: BRIDGE_PORT,
      piStatus: this.initStatus,
      recovery: { attempt: this.recoveryAttempts, maxAttempts: this.maxRecoveryAttempts, manualRestartAvailable: this.initStatus === "error" },
      error: this.initError || undefined,
      fcc: { baseUrl: `http://127.0.0.1:${FCC_PORT}`, healthy: await waitForHttp(`http://127.0.0.1:${FCC_PORT}/health`, 700, () => this.shuttingDown), ownership: this.fccOwnership },
      process: this.pi && this.activeLaunchTarget ? { pid: this.pi.pid, executable: this.activeLaunchTarget.executable, args: [...this.activeLaunchTarget.prefix, ...(this.activeSessionFile ? ["--mode", "rpc", "--session", this.activeSessionFile] : ["--mode", "rpc", "--session-dir", configuredSessionRoot()])], running: this.pi.exitCode === null, startedAt: this.processStartedAt } : null,
      workspacePath: this.workspacePath,
      sessionFile: this.activeSessionFile || this.piState.sessionFile || null,
      state: this.piState,
      messages: this.messages,
      sessionId: this.piState.sessionId || null,
      events: this.events.slice(-100),
    };
  }

  private authenticate(req: IncomingMessage, url: URL): boolean {
    const authorization = req.headers.authorization || "";
    const queryToken = url.searchParams.get("token") || "";
    const provided = authorization.startsWith("Bearer ") ? authorization.slice(7) : queryToken;
    return provided.length === this.token.length && provided === this.token;
  }

  private setCors(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers.origin;
    if (allowedOrigin(origin)) {
      res.setHeader("access-control-allow-origin", origin!);
      res.setHeader("vary", "Origin");
      res.setHeader("access-control-allow-headers", "authorization,content-type");
      res.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://127.0.0.1:${BRIDGE_PORT}`);
    this.setCors(req, res);
    res.setHeader("x-content-type-options", "nosniff");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname === "/health" && req.method === "GET") {
      writeJson(res, this.shuttingDown ? 503 : 200, { status: this.initStatus, bridgeStatus: this.shuttingDown ? "stopping" : "ready", piStatus: this.initStatus, pid: process.pid, ownerId: this.ownerId, error: this.initError || undefined, recoveryAttempts: this.recoveryAttempts, maxRecoveryAttempts: this.maxRecoveryAttempts });
      return;
    }
    if (url.pathname === "/api/bootstrap" && req.method === "GET") {
      if (!allowedOrigin(req.headers.origin)) return writeJson(res, 403, { error: "Origin is not allowed" });
      writeJson(res, 200, { token: this.tokenFromState, port: BRIDGE_PORT });
      return;
    }
    if (!this.authenticate(req, url)) return writeJson(res, 401, { error: "Unauthorized" });
    if (this.shuttingDown && url.pathname !== "/api/v1/shutdown") return writeJson(res, 503, { error: "Agent Bridge is shutting down; request was not submitted" });

    try {
      if (url.pathname === "/api/v1/recent-events" && req.method === "GET") {
        const since = Number(url.searchParams.get("since") || 0);
        writeJson(res, 200, { events: this.events.filter((item) => item.id > since).slice(-250), latest: this.nextEventId - 1 });
        return;
      }
      if (url.pathname === "/api/v1/restart" && req.method === "POST") {
        writeJson(res, 200, await this.restartPi());
        return;
      }
      if (url.pathname === "/api/v1/chat/connect" && req.method === "POST") {
        const body = await readBody(req);
        const result = await this.connectChat(body.sessionFile, body.cwd, body.force === true, body.runtime ?? "auto");
        writeJson(res, 200, result);
        return;
      }
      if (url.pathname === "/api/v1/state" && req.method === "GET") {
        writeJson(res, 200, await this.stateSnapshot());
        return;
      }
      if (url.pathname === "/api/v1/events" && req.method === "GET") {
        const since = Number(url.searchParams.get("since") || 0);
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        for (const event of this.events.filter((item) => item.id > since)) {
          res.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
        }
        this.subscribers.add(res);
        req.on("close", () => this.subscribers.delete(res));
        return;
      }
      if (url.pathname === "/api/v1/rpc" && req.method === "POST") {
        const body = await readBody(req);
        if (typeof body.command !== "string" || !RPC_COMMANDS.has(body.command)) {
          return writeJson(res, 400, { error: "Unsupported Pi RPC command" });
        }
        const fields = body.fields && typeof body.fields === "object" && !Array.isArray(body.fields) ? body.fields : {};
        const dispatchChild = this.pi, dispatchSession = this.activeSessionFile;
        const expectedRuntime = fields.expectedRuntime;
        if (expectedRuntime !== undefined && expectedRuntime !== "pi" && expectedRuntime !== "fcc") return writeJson(res, 400, { error: "Invalid expected runtime" });
        delete fields.expectedRuntime;
        if (this.switchingSession || (expectedRuntime !== undefined && expectedRuntime !== this.activeRuntime)) return writeJson(res, 409, { error: "Active Pi/FCC runtime changed; request was not submitted" });
        if (body.command === "set_auto_compaction" || body.command === "set_auto_retry") return writeJson(res, 403, { error: "This Pi command can persist protected settings; CloudTools does not issue it. Configure Pi through its own supported settings interface." });
        const allowedFields: Record<string, string[]> = {
          set_model: ["provider", "modelId"], set_thinking_level: ["level"], set_session_name: ["name"],
          set_auto_compaction: ["enabled"], set_auto_retry: ["enabled"], compact: ["customInstructions"],
          prompt: ["message", "streamingBehavior", "images", "attachmentSessionFile", "attachmentExpectedModel"], abort: [],
        };
        const allowed = allowedFields[body.command] || [];
        if (Object.keys(fields).some((key) => !allowed.includes(key))) return writeJson(res, 400, { error: "Unsupported fields for Pi RPC command" });
        for (const key of ["provider", "modelId", "level", "name", "customInstructions"]) {
          if (fields[key] !== undefined && (typeof fields[key] !== "string" || fields[key].length > 4000)) {
            return writeJson(res, 400, { error: `Invalid ${key} field` });
          }
        }
        for (const key of ["enabled"]) {
          if (fields[key] !== undefined && typeof fields[key] !== "boolean") return writeJson(res, 400, { error: `Invalid ${key} field` });
        }
        if (body.command === "prompt" && fields.images !== undefined) fields.images = validateImages(fields.images);
        if (body.command === "prompt" && (typeof fields.message !== "string" || (!fields.message.trim() && !fields.images?.length) || fields.message.length > 100000)) {
          return writeJson(res, 400, { error: "message must be a non-empty string up to 100 KB" });
        }
        if (body.command === "prompt" && fields.streamingBehavior !== undefined && !["steer", "followUp"].includes(fields.streamingBehavior)) {
          return writeJson(res, 400, { error: "Unsupported streaming behavior" });
        }
        if (body.command === "set_thinking_level" && !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(fields.level)) {
          return writeJson(res, 400, { error: "Unsupported thinking level" });
        }
        if (body.command === "prompt" && fields.images !== undefined) {
          fields.images = validateImages(fields.images);
          const current = await this.rpc("get_state", {}, 5000);
          if (!current.success) throw new Error("Could not verify the active Pi attachment target");
          if (typeof fields.attachmentSessionFile !== "string" || path.toNamespacedPath(fields.attachmentSessionFile).toLowerCase() !== path.toNamespacedPath(current.data?.sessionFile || this.activeSessionFile || "").toLowerCase()) throw new Error("Pi attachment conversation changed before submission");
          if (fields.attachmentExpectedModel?.id !== current.data?.model?.id || fields.attachmentExpectedModel?.provider !== current.data?.model?.provider) throw new Error("Pi attachment model changed before submission");
          if (fields.images.length && !current.data?.model?.input?.includes("image")) throw new Error("Selected Pi/FCC model does not support images");
          delete fields.attachmentSessionFile; delete fields.attachmentExpectedModel;
        } else if (fields.attachmentSessionFile !== undefined || fields.attachmentExpectedModel !== undefined) throw new Error("Attachment binding requires an image array");
        if (this.switchingSession || dispatchChild !== this.pi || dispatchSession !== this.activeSessionFile || (expectedRuntime !== undefined && expectedRuntime !== this.activeRuntime)) return writeJson(res, 409, { error: "Active Pi/FCC runtime changed before dispatch; request was not submitted" });
        const response = await this.rpc(body.command, fields, 30000);
        return writeJson(res, response.success ? 200 : 409, response);
      }
      if (url.pathname === "/api/v1/prompt" && req.method === "POST") {
        const body = await readBody(req);
        if (typeof body.message !== "string" || !body.message.trim()) return writeJson(res, 400, { error: "message must be a non-empty string" });
        const fields: Record<string, unknown> = { message: body.message };
        if (body.streamingBehavior === "steer" || body.streamingBehavior === "followUp") fields.streamingBehavior = body.streamingBehavior;
        else if (this.piState.isStreaming) fields.streamingBehavior = "followUp";
        const response = await this.rpc("prompt", fields, 15000);
        if (!response.success) return writeJson(res, 409, { error: response.error || "Pi rejected prompt", response });
        return writeJson(res, 202, { accepted: true, response, sessionId: this.piState.sessionId });
      }
      if (url.pathname === "/api/v1/abort" && req.method === "POST") {
        return writeJson(res, 200, await this.rpc("abort", {}, 30000));
      }
      if (url.pathname === "/api/v1/shutdown" && req.method === "POST") {
        this.shuttingDown = true;
        let scheduled = false;
        const shutdown = () => {
          if (scheduled) return;
          scheduled = true;
          void this.close().then(() => process.exit(0), () => process.exit(1));
        };
        res.once("finish", shutdown);
        res.once("close", shutdown);
        writeJson(res, 202, { accepted: true, message: "Agent Bridge is shutting down; owned Pi and FCC processes will be closed." });
        return;
      }
      if (url.pathname === "/api/v1/session" && req.method === "POST") {
        const body = await readBody(req);
        if (body.action === "get_messages") return writeJson(res, 200, await this.rpc("get_messages", {}, 15000));
        if (body.action === "get_state") return writeJson(res, 200, await this.rpc("get_state", {}, 10000));
        return writeJson(res, 400, { error: "Unsupported session action" });
      }
      if (url.pathname === "/api/v1/terminal/prompt" && req.method === "POST") {
        const body = await readBody(req);
        if (typeof body.message !== "string" || !body.message.trim()) return writeJson(res, 400, { error: "message required" });
        const response = await this.rpc("prompt", { message: body.message, ...(this.piState.isStreaming ? { streamingBehavior: "followUp" } : {}) }, 15000);
        return writeJson(res, response.success ? 202 : 409, response);
      }
      writeJson(res, 404, { error: "Not found" });
    } catch (error) {
      log("ERROR", "Bridge request failed", { path: url.pathname, error: error instanceof Error ? error.message : String(error) });
      writeJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  close(): Promise<void> {
    if (!this.shutdownTask) this.shutdownTask = this.closeBridge();
    return this.shutdownTask;
  }

  private async closeBridge(): Promise<void> {
    this.shuttingDown = true;
    for (const response of this.subscribers) response.end();
    this.subscribers.clear();
    let failure: unknown;
    try { await this.stopPiForSwitch(); } catch (error) { failure = error; }
    const fcc = this.ownedFcc;
    if (fcc) {
      try {
        await stopOwnedChild(fcc, FCC_STOP_GRACE_MS, FCC_STOP_FORCE_MS);
        if (this.ownedFcc === fcc) this.ownedFcc = null;
      } catch (error) { failure ||= error; }
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { this.server.closeAllConnections(); }, 2000);
      this.server.close(() => { clearTimeout(timer); resolve(); });
    });
    const state = readStateFile();
    if (state?.pid === process.pid && state?.ownerId === this.ownerId) {
      try { unlinkSync(STATE_PATH); } catch { /* best effort */ }
    }
    if (failure) throw failure;
  }
}

async function startBridge(): Promise<void> {
  mkdirSync(APP_DIR, { recursive: true });
  mkdirSync(LOG_DIR, { recursive: true });
  const token = randomBytes(32).toString("hex");
  const bridge = new AgentBridge(token);
  await bridge.start();

  const shutdown = () => {
    void bridge.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  process.once("SIGHUP", shutdown);
  process.stdin.resume();
}

// Tauri resource paths can use the Windows extended-length prefix (\\\\?\\).
// File URLs normalize that prefix, matching Node's import.meta.url representation.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  startBridge().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    log("ERROR", "Bridge startup failed", { error: message });
    console.error(message);
    process.exit(1);
  });
}

export { APP_DIR, LOG_PATH, STATE_PATH, log, redactLogValue, type BridgeStateFile };
