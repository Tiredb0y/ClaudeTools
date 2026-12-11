import { AgentBridgeClient } from "./agentBridgeClient.js";

export interface PiSessionResult {
  success: boolean;
  data?: any;
  error?: string;
}

/**
 * MCP adapter for the one shared Agent Bridge session. It deliberately does
 * not spawn Pi: the bridge owns the sole persistent `fcc-pi --mode rpc` child,
 * shared with the terminal and CloudTools UI.
 */
export class PiSessionManager {
  private readonly bridge = new AgentBridgeClient();

  async startSession(args: {
    workspace_path: string;
    model?: string;
    session_name?: string;
  }): Promise<PiSessionResult> {
    try {
      // Do not pass model/session overrides: FCC and Pi's existing settings are
      // authoritative. A caller can inspect the actual session via this result.
      const state = await this.bridge.state(args.workspace_path);
      if (this.normalize(args.workspace_path) !== this.normalize(state.workspacePath)) {
        return { success: false, error: `The shared Pi session is already bound to ${state.workspacePath}; refusing to start a duplicate session for ${args.workspace_path}.` };
      }
      return {
        success: true,
        data: {
          session_id: state.sessionId,
          session_file: state.sessionFile,
          workspace_path: state.workspacePath,
          pid: state.process?.pid,
          model: state.state?.model?.id,
          reused: true,
          requested_workspace_matches: this.normalize(args.workspace_path) === this.normalize(state.workspacePath),
          note: "Reusing the one persistent fcc-pi RPC session; FCC/Pi model and provider configuration were not changed.",
        },
      };
    } catch (error) {
      return { success: false, error: this.message(error) };
    }
  }

  async sendMessage(args: {
    session_id?: string;
    message: string;
    files?: string[];
    timeout?: number;
  }): Promise<PiSessionResult> {
    try {
      const state = await this.bridge.state();
      if (args.session_id && args.session_id !== state.sessionId) {
        return { success: false, error: `Session ${args.session_id} is not the shared live session (${state.sessionId || "none"}).` };
      }
      const message = args.files?.length
        ? `${args.message}\n\nRelevant file paths (read them from the workspace as needed):\n${args.files.map((file) => `- ${file}`).join("\n")}`
        : args.message;
      const result = await this.bridge.prompt(message, state.state?.isStreaming ? "steer" : undefined);
      return { success: true, data: { session_id: state.sessionId, accepted: true, response: result.response, note: "Pi is processing this prompt in the shared session. Follow live output in CloudTools or the terminal." } };
    } catch (error) {
      return { success: false, error: this.message(error) };
    }
  }

  async executeTask(args: {
    workspace_path: string;
    prompt: string;
    model?: string;
    files?: string[];
    timeout?: number;
  }): Promise<PiSessionResult> {
    try {
      const state = await this.bridge.state(args.workspace_path);
      if (this.normalize(args.workspace_path) !== this.normalize(state.workspacePath)) {
        return { success: false, error: `The shared Pi session is bound to ${state.workspacePath}; refusing to run this task in a different workspace.` };
      }
      const prompt = args.files?.length
        ? `${args.prompt}\n\nRelevant file paths (read them from the workspace as needed):\n${args.files.map((file) => `- ${file}`).join("\n")}`
        : args.prompt;
      const result = await this.bridge.prompt(prompt, state.state?.isStreaming ? "steer" : undefined);
      return { success: true, data: { session_id: state.sessionId, accepted: true, response: result.response, workspace_path: state.workspacePath, requested_workspace_matches: this.normalize(args.workspace_path) === this.normalize(state.workspacePath), note: "Sent to the shared persistent session; it was not closed after this task." } };
    } catch (error) {
      return { success: false, error: this.message(error) };
    }
  }

  async abortSession(args: { session_id?: string }): Promise<PiSessionResult> {
    try {
      const state = await this.bridge.state();
      if (args.session_id && args.session_id !== state.sessionId) {
        return { success: false, error: `Session ${args.session_id} is not the shared live session (${state.sessionId || "none"}).` };
      }
      const result = await this.bridge.abort();
      return { success: true, data: { session_id: state.sessionId, aborted: true, response: result } };
    } catch (error) {
      return { success: false, error: this.message(error) };
    }
  }

  async getSessionStatus(args: { session_id?: string }): Promise<PiSessionResult> {
    try {
      const state = await this.bridge.state();
      if (args.session_id && args.session_id !== state.sessionId) {
        return { success: false, error: `Session ${args.session_id} is not the shared live session (${state.sessionId || "none"}).` };
      }
      return { success: true, data: state };
    } catch (error) {
      return { success: false, error: this.message(error) };
    }
  }

  async listSessions(): Promise<PiSessionResult> {
    try {
      const state = await this.bridge.state();
      const sessions = state.sessionId ? [{
        session_id: state.sessionId,
        session_file: state.sessionFile,
        workspace_path: state.workspacePath,
        model: state.state?.model?.id,
        is_active: !!state.process?.running,
        is_streaming: !!state.state?.isStreaming,
        pid: state.process?.pid,
        started_at: state.process?.startedAt,
      }] : [];
      return { success: true, data: { sessions, count: sessions.length, shared: true, bridge_status: state.status } };
    } catch (error) {
      return { success: false, error: this.message(error) };
    }
  }

  async cleanup(): Promise<void> {
    // The bridge owns the persistent session. MCP disconnect must not terminate
    // it, because the terminal and dashboard continue using it.
  }

  private normalize(value: string | undefined): string {
    return (value || "").replace(/\\/g, "/").replace(/\/+$/g, "").replace(/\/{2,}/g, "/").toLowerCase();
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
