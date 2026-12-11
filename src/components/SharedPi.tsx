import { FormEvent, ChangeEvent, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./SharedPi.css";

type BridgeSnapshot = {
  status: "starting" | "ready" | "error";
  bridgePort?: number;
  recovery?: { attempt: number; maxAttempts: number; manualRestartAvailable: boolean };
  error?: string;
  fcc?: { baseUrl: string; healthy: boolean };
  process?: { pid: number; executable: string; args: string[]; running: boolean; startedAt: number } | null;
  workspacePath?: string;
  sessionId?: string | null;
  sessionFile?: string | null;
  state?: {
    model?: { id?: string; provider?: string; baseUrl?: string };
    isStreaming?: boolean;
    isCompacting?: boolean;
    messageCount?: number;
    pendingMessageCount?: number;
    sessionName?: string;
    sessionId?: string;
    sessionFile?: string;
    thinkingLevel?: string;
  };
  messages?: any[];
};

type BridgeEvent = { id: number; at: string; record: Record<string, any> };

function messageText(message: any): string {
  const error = typeof message?.errorMessage === "string" ? message.errorMessage : "";
  if (typeof message?.content === "string") return [message.content, error].filter(Boolean).join("\n\n");
  if (!Array.isArray(message?.content)) return error;
  const text = message.content.map((part: any) => {
    if (part.type === "text" || part.type === "thinking") return part.text || "";
    if (part.type === "toolCall") return `Tool call: ${part.name}\n${JSON.stringify(part.arguments || {}, null, 2)}`;
    if (part.type === "toolResult") return `Tool result: ${part.toolName || "tool"}\n${part.content?.map((c: any) => c.text || "").join("\n") || ""}`;
    return "";
  }).filter(Boolean).join("\n\n");
  return [text, error].filter(Boolean).join("\n\n");
}

export default function SharedPi() {
  const [bridgeUrl, setBridgeUrl] = useState("");
  const [token, setToken] = useState("");
  const [snapshot, setSnapshot] = useState<BridgeSnapshot | null>(null);
  const [events, setEvents] = useState<BridgeEvent[]>([]);
  const [prompt, setPrompt] = useState(() => localStorage.getItem("cloudtools-shared-pi-draft") || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lastUpdate, setLastUpdate] = useState("");
  const [models, setModels] = useState<any[]>([]);
  const [thinkingLevels, setThinkingLevels] = useState<string[]>([]);
  const [thinkingLevel, setThinkingLevel] = useState("off");
  const [piCommands, setPiCommands] = useState<any[]>([]);
  const [usage, setUsage] = useState<any>(null);
  const [liveText, setLiveText] = useState("");
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const refreshInFlight = useRef(false);

  const api = useCallback(async (pathname: string, init: RequestInit = {}) => {
    if (!token || !bridgeUrl) throw new Error("Waiting for the local Agent Bridge connection");
    const response = await fetch(`${bridgeUrl}${pathname}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
      signal: init.signal || AbortSignal.timeout(12000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Bridge returned HTTP ${response.status}`);
    return data;
  }, [token, bridgeUrl]);

  const refresh = useCallback(async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    try {
      const value = await api("/api/v1/state");
      setSnapshot(value);
      setLastUpdate(new Date().toLocaleTimeString());
      setError(value.status === "error" ? value.error || "Agent Bridge error" : "");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { refreshInFlight.current = false; }
  }, [api]);

  const loadCapabilities = useCallback(async () => {
    try {
      const [modelResult, thinkingResult, commandResult, statsResult] = await Promise.all([
        api("/api/v1/rpc", { method: "POST", body: JSON.stringify({ command: "get_available_models" }) }),
        api("/api/v1/rpc", { method: "POST", body: JSON.stringify({ command: "get_available_thinking_levels" }) }),
        api("/api/v1/rpc", { method: "POST", body: JSON.stringify({ command: "get_commands" }) }),
        api("/api/v1/rpc", { method: "POST", body: JSON.stringify({ command: "get_session_stats" }) }),
      ]);
      setModels(modelResult.data?.models || []);
      setThinkingLevels((thinkingResult.data?.levels || thinkingResult.data?.thinkingLevels || []).map((item: any) => typeof item === "string" ? item : item.level).filter(Boolean));
      setPiCommands(commandResult.data?.commands || []);
      setUsage(statsResult.data || null);
      setThinkingLevel(snapshot?.state?.thinkingLevel || "off");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [api, snapshot?.state?.thinkingLevel]);

  useEffect(() => {
    localStorage.setItem("cloudtools-shared-pi-draft", prompt);
  }, [prompt]);

  useEffect(() => {
    let disposed = false;
    const bootstrap = async () => {
      try {
        const initial = await invoke<BridgeSnapshot>("pi_chats_state");
        if (disposed) return;
        if (!initial.bridgePort) throw new Error("Desktop service did not return the bridge port");
        const origin = `http://127.0.0.1:${initial.bridgePort}`;
        setBridgeUrl(origin);
        setSnapshot(initial);
        const response = await fetch(`${origin}/api/bootstrap`, { signal: AbortSignal.timeout(5000) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Bridge bootstrap failed");
        if (!disposed) setToken(data.token);
      } catch (e) {
        if (!disposed) setError(`Could not connect to the local Pi bridge: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    void bootstrap();
    return () => { disposed = true; };
  }, [connectionAttempt]);

  useEffect(() => {
    if (!token) return;
    void refresh();
    const poll = window.setInterval(() => void refresh(), 1800);
    const controller = new AbortController();
    let lastId = 0;
    const stream = async () => {
      try {
        const response = await fetch(`${bridgeUrl}/api/v1/events?since=${lastId}`, {
          headers: { authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!response.ok || !response.body) throw new Error(`Event stream failed: ${response.status}`);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split("\n\n");
          buffer = blocks.pop() || "";
          for (const block of blocks) {
            const dataLine = block.split("\n").find((line) => line.startsWith("data: "));
            if (!dataLine) continue;
            try {
              const event = JSON.parse(dataLine.slice(6)) as BridgeEvent;
              if (event.id <= lastId) continue;
              lastId = event.id;
              setEvents((current) => [...current.slice(-199), event]);
              const kind = event.record.type === "event" ? event.record.event : event.record.type;
              const update = event.record.assistantMessageEvent;
              if (kind === "message_start" && event.record.message?.role === "assistant") setLiveText("");
              if (kind === "message_update" && update?.type === "text_delta") setLiveText(text => text + (update.delta || ""));
              if (kind === "message_end" || kind === "agent_settled") { setLiveText(""); void refresh(); }
              setLastUpdate(new Date().toLocaleTimeString());
            } catch { /* ignore malformed event frame */ }
          }
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      }
    };
    const reconnect = async () => {
      while (!controller.signal.aborted) {
        await stream();
        if (controller.signal.aborted) return;
        await new Promise<void>(resolve => {
          const timer = window.setTimeout(resolve, 1500);
          controller.signal.addEventListener("abort", () => { window.clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    };
    void reconnect();
    return () => { window.clearInterval(poll); controller.abort(); };
  }, [token, refresh]);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [snapshot?.messages?.length, liveText]);

  const submitPrompt = async (event: FormEvent) => {
    event.preventDefault();
    const message = prompt.trim();
    if (!message || busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/v1/prompt", { method: "POST", body: JSON.stringify({ message, streamingBehavior: snapshot?.state?.isStreaming ? "followUp" : undefined }) });
      setPrompt("");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const abort = async () => {
    setBusy(true);
    try { await api("/api/v1/abort", { method: "POST", body: "{}" }); await refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const restartPi = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await invoke<BridgeSnapshot>("pi_chats_restart");
      setSnapshot(result);
      setError("");
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Pi restart failed"); }
    finally { setBusy(false); }
  };

  const runRpc = async (command: string, fields: Record<string, unknown> = {}) => {
    setBusy(true);
    setError("");
    try {
      const result = await api("/api/v1/rpc", { method: "POST", body: JSON.stringify({ command, fields }) });
      if (command === "get_session_stats") setUsage(result.data || null);
      if (command === "get_state") await refresh();
      else await loadCapabilities();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const renameActive = async () => {
    const current = snapshot?.state?.sessionName || "";
    const name = window.prompt("Name the active Pi session", current);
    if (name === null || !name.trim()) return;
    await runRpc("set_session_name", { name: name.trim().slice(0, 180) });
  };

  const changeModel = async (event: ChangeEvent<HTMLSelectElement>) => {
    const value = event.target.value;
    const model = models.find((item) => `${item.provider}/${item.id}` === value);
    if (!model) return;
    try {
      await api("/api/v1/rpc", { method: "POST", body: JSON.stringify({ command: "set_model", fields: { provider: model.provider, modelId: model.id } }) });
      await refresh();
      await loadCapabilities();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  const changeThinking = async (event: ChangeEvent<HTMLSelectElement>) => {
    const level = event.target.value;
    try {
      await api("/api/v1/rpc", { method: "POST", body: JSON.stringify({ command: "set_thinking_level", fields: { level } }) });
      setThinkingLevel(level);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  const insertCommand = (event: ChangeEvent<HTMLSelectElement>) => {
    const name = event.target.value;
    if (name) setPrompt((current) => `${current}${current ? "\n" : ""}/${name} `);
    event.target.value = "";
  };

  const ready = snapshot?.status === "ready";
  useEffect(() => {
    if (ready) void loadCapabilities();
  }, [ready, loadCapabilities]);

  const messages = snapshot?.messages || [];

  return (
    <section className="shared-pi">
      <header className="page-header shared-pi-header">
        <div><div className="page-eyebrow">CONNECTED WORKSPACE</div><h2>Shared Pi</h2><p>One conversation across your desktop, terminal and MCP clients.</p></div>
        <div className="pi-chat-actions"><button className="btn btn-secondary btn-sm" onClick={() => void refresh()} disabled={!token}>Refresh</button><button className="btn btn-secondary btn-sm" onClick={() => { setToken(""); setConnectionAttempt(n => n + 1); }}>Reconnect</button></div>
        {snapshot?.status === "error" && <button className="btn btn-primary btn-sm" onClick={() => void restartPi()} disabled={busy}>Restart Pi</button>}
      </header>

      <div className="shared-status-grid">
        <div className="card"><span className={`status-badge ${ready ? "connected" : snapshot?.status === "error" ? "error" : "disconnected"}`}>{snapshot?.status || "connecting"}</span><strong>{snapshot?.state?.isStreaming ? "Pi is working" : ready ? "Pi is ready" : "Waiting for bridge"}</strong><small>{lastUpdate ? `Updated ${lastUpdate}` : "Waiting for live status"}</small></div>
        <div className="card"><small>FCC service</small><strong>{snapshot?.fcc?.healthy ? "Healthy" : "Unavailable"}</strong><small>{snapshot?.fcc?.baseUrl || "http://127.0.0.1:8082"}</small></div>
        <div className="card"><small>Pi process</small><strong>{snapshot?.process?.running ? `PID ${snapshot.process.pid}` : "Not running"}</strong><small>{snapshot?.process?.executable || "fcc-pi"} --mode rpc</small></div>
        <div className="card"><small>Configured model</small><strong>{snapshot?.state?.model?.id || "Loading from Pi"}</strong><small>{snapshot?.state?.model?.provider || "Provider unchanged"}</small></div>
        <div className="card"><small>Context utilization</small><strong>{usage?.contextUsage?.percent != null ? `${Math.round(usage.contextUsage.percent)}%` : "—"}</strong><small>{usage?.tokens?.total ? `${Number(usage.tokens.total).toLocaleString()} total tokens` : "Usage not reported"}</small></div>
      </div>

      <div className="card shared-session-meta">
        <div><small>Session ID</small><code>{snapshot?.sessionId || snapshot?.state?.sessionId || "Waiting for Pi RPC"}</code></div>
        <div><small>Workspace</small><code>{snapshot?.workspacePath || "—"}</code></div>
        <div><small>Persistent session file</small><code>{snapshot?.sessionFile || snapshot?.state?.sessionFile || "Pi has not reported a session file"}</code></div>
        <div><small>Messages / pending</small><code>{snapshot?.state?.messageCount ?? "—"} / {snapshot?.state?.pendingMessageCount ?? 0}</code></div>
      </div>

      {error && <div className="shared-error" role="alert">{error}</div>}

      <div className="card shared-conversation">
        <div className="card-header"><h3 className="card-title">Conversation</h3><span>{messages.length} message(s), polled from the live Pi session</span></div>
        <div className="conversation-list">
          {messages.length ? messages.map((message, index) => {
            const text = messageText(message);
            return <article className={`conversation-message ${message.role || "unknown"}`} key={`${message.timestamp || index}-${index}`}>
              <div className="conversation-role">{message.role || "message"}{message.timestamp ? ` · ${new Date(message.timestamp).toLocaleTimeString()}` : ""}</div>
              {text ? <pre>{text}</pre> : <details><summary>Session event details</summary><pre>{JSON.stringify(message, null, 2)}</pre></details>}
            </article>;
          }) : <div className="empty-state"><div className="empty-state-text">{ready ? "No conversation messages in this Pi session yet." : "Connecting to the shared live Pi process…"}</div></div>}
          {liveText && <article className="conversation-message assistant" aria-label="Pi response in progress"><div className="conversation-role">Pi · responding</div><pre>{liveText}</pre></article>}
          <div ref={endRef} />
        </div>
        <form className="shared-prompt" onSubmit={submitPrompt}>
          <div className="pi-controls">
            <label>Model<select value={models.some((item) => item.provider === snapshot?.state?.model?.provider && item.id === snapshot?.state?.model?.id) ? `${snapshot?.state?.model?.provider}/${snapshot?.state?.model?.id}` : ""} onChange={changeModel} disabled={!ready || busy || models.length === 0}><option value="">Current Pi model</option>{models.map((model) => <option key={`${model.provider}/${model.id}`} value={`${model.provider}/${model.id}`}>{model.provider} / {model.id}</option>)}</select></label>
            <label>Thinking<select value={thinkingLevel} onChange={changeThinking} disabled={!ready || busy || thinkingLevels.length === 0}>{(thinkingLevels.length ? thinkingLevels : [thinkingLevel]).map((level) => <option key={level} value={level}>{level}</option>)}</select></label>
            <label>Commands<select defaultValue="" onChange={insertCommand} disabled={!ready || busy}><option value="">Insert Pi command…</option>{piCommands.map((command) => <option key={command.name} value={command.name}>/{command.name}{command.source ? ` · ${command.source}` : ""}</option>)}</select></label>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void renameActive()} disabled={!ready || busy}>Rename active</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void runRpc("compact")} disabled={!ready || busy || snapshot?.state?.isStreaming}>Summarize</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void runRpc("clone")} disabled={!ready || busy || snapshot?.state?.isStreaming}>Clone session</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void runRpc("get_session_stats")} disabled={!ready || busy}>Refresh usage</button>
          </div>
          <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(event) => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} placeholder="Send a prompt to this same Pi session…" rows={3} disabled={!ready || busy} />
          <div className="shared-prompt-actions"><small>Prompt goes through Pi RPC; no second Pi process is started.</small><div><button type="button" className="btn btn-danger btn-sm" onClick={() => void abort()} disabled={!ready || busy || !snapshot?.state?.isStreaming}>Stop response</button><button className="btn btn-primary" type="submit" disabled={!ready || busy || !prompt.trim()}>{busy ? "Sending…" : snapshot?.state?.isStreaming ? "Queue follow-up" : "Send message"}</button></div></div>
        </form>
      </div>

      <div className="card">
        <div className="card-header"><h3 className="card-title">Live process events</h3><span>Server-Sent Events from the same RPC child</span></div>
        <div className="live-events">{events.slice(-80).map((event) => <div className="live-event" key={event.id}><time>{new Date(event.at).toLocaleTimeString()}</time><code>{event.record.event || event.record.command || event.record.type || "rpc"}</code><span>{event.record.assistantMessageEvent?.delta || event.record.message?.role || event.record.type === "response" ? JSON.stringify(event.record.data?.disposition || event.record.assistantMessageEvent?.delta || event.record.message?.content || event.record.data || "").slice(0, 180) : JSON.stringify(event.record).slice(0, 180)}</span></div>)}{events.length === 0 && <div className="empty-state-text">Waiting for Pi events…</div>}</div>
      </div>
    </section>
  );
}
