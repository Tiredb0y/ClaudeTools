import { invoke } from "@tauri-apps/api/core";

export type AssistantRuntime = "pi" | "claude-code";
export type AssistantStatus = { busy: boolean; connection: string; session: string };
export interface AssistantAdapter {
  readonly runtime: AssistantRuntime;
  send(message: string): Promise<unknown>;
  cancel(): Promise<unknown>;
}
export function piAssistantAdapter(rpc: (command: string, fields?: Record<string, unknown>) => Promise<unknown>): AssistantAdapter {
  return { runtime: "pi", send: (message) => rpc("prompt", { message }), cancel: () => rpc("abort") };
}
export function claudeCodeRequest<T>(action: string, input: Record<string, unknown> = {}): Promise<T> {
  return invoke<T>("claude_code_request", { action, input });
}
export const claudeCodeAdapter: AssistantAdapter = {
  runtime: "claude-code", send: (message) => claudeCodeRequest("send", { message }), cancel: () => claudeCodeRequest("cancel"),
};
