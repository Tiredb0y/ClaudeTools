import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";

const statePath = path.join(process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local"), "CloudTools", "agent-bridge.json");

function loadState(): { port: number; token: string } {
  try {
    return JSON.parse(readFileSync(statePath, "utf8"));
  } catch {
    throw new Error(`Cannot read Agent Bridge state at ${statePath}. Start with pi-claude first.`);
  }
}

async function main(): Promise<void> {
  const state = loadState();
  const base = `http://127.0.0.1:${state.port}`;
  const headers = { authorization: `Bearer ${state.token}`, "content-type": "application/json" };
  const snapshotResponse = await fetch(`${base}/api/v1/state`, { headers, signal: AbortSignal.timeout(10000) });
  if (!snapshotResponse.ok) throw new Error(`Agent Bridge unavailable: HTTP ${snapshotResponse.status}`);
  const snapshot: any = await snapshotResponse.json();
  if (snapshot.status !== "ready") throw new Error(snapshot.error || "Shared Pi RPC is not ready yet");

  console.log("CloudTools shared Pi terminal");
  console.log(`Session: ${snapshot.sessionId || "pending"}  |  PID: ${snapshot.process?.pid || "—"}`);
  console.log(`Model: ${snapshot.state?.model?.id || "Pi default"}  |  Workspace: ${snapshot.workspacePath || process.cwd()}`);
  console.log("Commands: /status, /stop, /quit, /shutdown. /quit only exits this terminal; /shutdown closes the shared session for all clients.\n");

  let streamAbort = new AbortController();
  const stream = async () => {
    let lastId = 0;
    while (!streamAbort.signal.aborted) {
      try {
        const response = await fetch(`${base}/api/v1/events?since=${lastId}`, { headers, signal: streamAbort.signal });
        if (!response.ok || !response.body) throw new Error(`SSE status ${response.status}`);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!streamAbort.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split("\n\n");
          buffer = blocks.pop() || "";
          for (const block of blocks) {
            const idLine = block.split("\n").find((line) => line.startsWith("id: "));
            const dataLine = block.split("\n").find((line) => line.startsWith("data: "));
            if (idLine) lastId = Number(idLine.slice(4)) || lastId;
            if (!dataLine) continue;
            try {
              const event = JSON.parse(dataLine.slice(6));
              const record = event.record || {};
              const kind = record.type === "event" ? record.event : record.type;
              const delta = record.assistantMessageEvent?.delta;
              if (typeof delta === "string") process.stdout.write(delta);
              else if (kind === "tool_execution_start") console.log(`\n[tool] ${record.toolName}`);
              else if (kind === "agent_start") console.log("\n[Pi started]");
              else if (kind === "agent_settled") console.log(`\n[Pi settled${record.aborted ? ", aborted" : ""}]`);
              else if (kind === "bridge_error") console.error(`\n[bridge error] ${record.message}`);
              else if (kind === "process_exit") console.error(`\n[fcc-pi exited: ${record.code ?? record.signal}]`);
              else if (record.type === "response" && record.command === "get_state") { /* state poll */ }
            } catch { /* ignore malformed event */ }
          }
        }
      } catch (error) {
        if (!streamAbort.signal.aborted) {
          console.error(`\n[bridge stream reconnecting] ${error instanceof Error ? error.message : String(error)}`);
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
    }
  };
  void stream();

  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "pi> " });
  rl.prompt();
  rl.on("line", async (input) => {
    const text = input.trim();
    if (!text) return rl.prompt();
    if (text === "/quit") {
      streamAbort.abort();
      rl.close();
      return;
    }
    if (text === "/shutdown") {
      try {
        const r = await fetch(`${base}/api/v1/shutdown`, { method: "POST", headers, body: "{}", signal: AbortSignal.timeout(2000) });
        console.log(await r.text());
      } catch { /* bridge may close while response is being delivered */ }
      streamAbort.abort();
      rl.close();
      return;
    }
    if (text === "/status") {
      try {
        const r = await fetch(`${base}/api/v1/state`, { headers, signal: AbortSignal.timeout(10000) });
        const s: any = await r.json();
        console.log(JSON.stringify({ status: s.status, sessionId: s.sessionId, pid: s.process?.pid, model: s.state?.model?.id, streaming: s.state?.isStreaming, messages: s.state?.messageCount, workspace: s.workspacePath }, null, 2));
      } catch (error) { console.error(String(error)); }
      return rl.prompt();
    }
    if (text === "/stop") {
      try {
        const r = await fetch(`${base}/api/v1/abort`, { method: "POST", headers, body: "{}", signal: AbortSignal.timeout(30000) });
        console.log(await r.text());
      } catch (error) { console.error(String(error)); }
      return rl.prompt();
    }
    try {
      const r = await fetch(`${base}/api/v1/terminal/prompt`, { method: "POST", headers, body: JSON.stringify({ message: input }), signal: AbortSignal.timeout(20000) });
      const body: any = await r.json();
      if (!r.ok) console.error(body.error || JSON.stringify(body));
    } catch (error) { console.error(error instanceof Error ? error.message : String(error)); }
    rl.prompt();
  });
  rl.on("close", () => { streamAbort.abort(); process.exit(0); });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
