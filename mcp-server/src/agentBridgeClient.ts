import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

interface BridgeState {
  pid: number;
  port: number;
  token: string;
  bridgeStatus?: string;
  piStatus?: string;
  status?: string;
}

export class AgentBridgeClient {
  private bridgeState: BridgeState | null = null;
  private starting: Promise<void> | null = null;
  private readonly statePath = path.join(
    process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || process.cwd(), "AppData", "Local"),
    "CloudTools",
    "agent-bridge.json",
  );
  private readonly scriptPath = fileURLToPath(new URL(import.meta.url.endsWith(".mjs") ? "./agentBridge.mjs" : "./agentBridge.js", import.meta.url));

  async ensureRunning(timeoutMs = 60000, workspace?: string): Promise<void> {
    if (this.starting) return this.starting;
    this.starting = this.startBridge(timeoutMs, workspace);
    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private async startBridge(timeoutMs: number, workspace?: string): Promise<void> {
    let state = this.readState();
    if (state && await this.healthy(state, false)) {
      this.bridgeState = state;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await this.healthy(state, true)) return;
        await delay(300);
      }
      throw new Error(`Agent Bridge PID ${state.pid} did not report ready within ${timeoutMs}ms`);
    }

    if (!workspace) {
      throw new Error("The shared Agent Bridge is not running. Start it with pi-claude first, or call pi_start_session with an explicit workspace path.");
    }
    if (!existsSync(this.scriptPath)) {
      throw new Error(`Agent Bridge entrypoint not found: ${this.scriptPath}. Rebuild the MCP server.`);
    }

    const port = Number(process.env.CLOUDTOOLS_BRIDGE_PORT || state?.port || 43127);
    const child = spawn(process.execPath, [this.scriptPath], {
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      env: { ...process.env, CLOUDTOOLS_BRIDGE_PORT: String(port), ...(workspace ? { CLOUDTOOLS_WORKSPACE: workspace } : {}) },
    });
    child.once("error", (error) => console.error(`[MCP] Agent Bridge launch error: ${error.message}`));
    child.unref();

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await delay(300);
      state = this.readState();
      if (state && await this.healthy(state, true)) {
        this.bridgeState = state;
        return;
      }
    }
    throw new Error(`Agent Bridge did not become healthy within ${timeoutMs}ms`);
  }

  async request<T = any>(pathname: string, init: RequestInit = {}): Promise<T> {
    await this.ensureRunning();
    const state = this.bridgeState!;
    const response = await fetch(`http://127.0.0.1:${state.port}${pathname}`, {
      ...init,
      headers: {
        authorization: `Bearer ${state.token}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...init.headers,
      },
      signal: init.signal || AbortSignal.timeout(30000),
    });
    const body = await response.json().catch(() => ({})) as any;
    if (!response.ok) throw new Error(body.error || `Agent Bridge returned HTTP ${response.status}`);
    return body as T;
  }

  async state(workspace?: string): Promise<any> {
    await this.ensureRunning(60000, workspace);
    return this.request("/api/v1/state");
  }

  async prompt(message: string, streamingBehavior?: "steer" | "followUp"): Promise<any> {
    return this.request("/api/v1/prompt", {
      method: "POST",
      body: JSON.stringify({ message, streamingBehavior }),
    });
  }

  async abort(): Promise<any> {
    return this.request("/api/v1/abort", { method: "POST", body: "{}" });
  }

  private readState(): BridgeState | null {
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, "utf8")) as BridgeState;
      if (!parsed.port || !parsed.token || !parsed.pid) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  private async healthy(state: BridgeState, requireReady: boolean): Promise<boolean> {
    let health: { pid?: number; status?: string; bridgeStatus?: string; piStatus?: string; error?: string };
    try {
      const response = await fetch(`http://127.0.0.1:${state.port}/health`, { signal: AbortSignal.timeout(1000) });
      if (!response.ok) return false;
      health = await response.json() as { pid?: number; status?: string; bridgeStatus?: string; piStatus?: string; error?: string };
    } catch {
      return false;
    }
    if (health.pid !== state.pid) return false;
    const bridgeStatus = health.bridgeStatus || health.status;
    if (bridgeStatus === "error") throw new Error(`Agent Bridge PID ${state.pid} failed to start`);
    return !requireReady || bridgeStatus === "ready";
  }
}
