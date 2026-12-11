import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save, confirm as confirmDialog } from "@tauri-apps/plugin-dialog";
import "./PiChats.css";
import { ChatDrawerContent, useChatNavigation } from "./ChatNavigation";
import { useChatAttachments, AttachmentHistory } from "./ChatAttachments";
import { ChatComposer, ChatIcon, ChatMessage, ChatTranscript } from "./ChatPrimitives";
import ClaudeCodeChats from "./ClaudeCodeChats";
import ClaudeDesktopChats from "./ClaudeDesktopChats";
import { piAssistantAdapter } from "../lib/assistantRuntime";
import type { AssistantStatus } from "../lib/assistantRuntime";

type Summary = { key: string; legacyKey?: string; file: string; cwd: string; title: string; updated: number; count: number; sessionId: string; pinned: boolean };
type Message = { role: string; text: string; timestamp?: string | null; model?: string | null; streaming?: boolean };
type Conversation = { summary: Summary; messages: Message[] };
type Deleted = { folder: string; original: string; title?: string; deletedAt?: number };
type RpcResponse = { type?: string; command?: string; success?: boolean; data?: Record<string, any>; error?: string; id?: string | number };
type BridgeEvent = { id: number; at?: string; record: Record<string, any> };

type ChatPreferences = { fontSize: number; enterSend: boolean; autoCompaction: boolean; autoRetry: boolean; saveDrafts: boolean; showLog: boolean };
type ActivityItem = { id: number; at?: string; label: string };
type SessionStats = { userMessages?: number; assistantMessages?: number; toolCalls?: number; tokens?: { total?: number; input?: number; output?: number }; cost?: number; contextUsage?: { contextWindow?: number; percent?: number } };
type PiPaths = { agentDir: string; sessionDir: string; nodePath: string };
const PREFERENCES_KEY = "cloudtools-pi-chats-preferences";
const DEFAULT_PREFERENCES: ChatPreferences = { fontSize: 13, enterSend: true, autoCompaction: true, autoRetry: true, saveDrafts: true, showLog: false };

function loadPreferences(imported?: Partial<ChatPreferences>): ChatPreferences {
  try {
    const value = imported ?? JSON.parse(localStorage.getItem(PREFERENCES_KEY) || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return DEFAULT_PREFERENCES;
    return {
      fontSize: typeof value.fontSize === "number" && Number.isFinite(value.fontSize) ? Math.max(11, Math.min(22, Math.round(value.fontSize))) : DEFAULT_PREFERENCES.fontSize,
      enterSend: typeof value.enterSend === "boolean" ? value.enterSend : DEFAULT_PREFERENCES.enterSend,
      autoCompaction: typeof value.autoCompaction === "boolean" ? value.autoCompaction : DEFAULT_PREFERENCES.autoCompaction,
      autoRetry: typeof value.autoRetry === "boolean" ? value.autoRetry : DEFAULT_PREFERENCES.autoRetry,
      saveDrafts: typeof value.saveDrafts === "boolean" ? value.saveDrafts : DEFAULT_PREFERENCES.saveDrafts,
      showLog: typeof value.showLog === "boolean" ? value.showLog : DEFAULT_PREFERENCES.showLog,
    };
  } catch { return DEFAULT_PREFERENCES; }
}

function samePath(left?: string | null, right?: string | null): boolean {
  const normalize = (value: string) => {
    const path = value.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
    return /^[a-z]:[\\/]|^\\\\/i.test(path) ? path.replace(/\//g, "\\").toLowerCase() : path;
  };
  return left != null && right != null && normalize(left) === normalize(right);
}

function normalizeSearch(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase()
    .replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/[ۀة]/g, "ه")
    .replace(/[أإٱ]/g, "ا").replace(/ؤ/g, "و")
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0))
    .replace(/[\u0300-\u036f\u064b-\u065f\u0670]/g, "")
    .replace(/[\u200c\u200d\u200e\u200f\u0640]/g, " ");
}

export default function PiChats() {
  const [runtime, setRuntime] = useState<"pi" | "fcc" | "claude-desktop">("pi");
  const [piMode, setPiMode] = useState<"pi" | "fcc">("pi");
  const [showIndependent, setShowIndependent] = useState(false);
  const [visitedDesktop, setVisitedDesktop] = useState(false);
  const [visitedClaude, setVisitedClaude] = useState(false);
  const [piStatus, setPiStatus] = useState<AssistantStatus>({ busy: false, connection: "Not connected", session: "No session" });
  const [claudeStatus, setClaudeStatus] = useState<AssistantStatus>({ busy: false, connection: "Not checked", session: "No session" });
  const [desktopStatus, setDesktopStatus] = useState<AssistantStatus>({ busy: false, connection: "Not checked", session: "No session" });
  const status = showIndependent ? claudeStatus : runtime === "claude-desktop" ? desktopStatus : piStatus;
  const navigation = useChatNavigation();
  const selector = <select aria-label="Assistant runtime" value={runtime} disabled={piStatus.busy || claudeStatus.busy || desktopStatus.busy} onChange={(event) => { const next = event.target.value as typeof runtime; setRuntime(next); setShowIndependent(false); if (next === "pi" || next === "fcc") setPiMode(next); if (next === "claude-desktop") setVisitedDesktop(true); }}><option value="pi">Pi Normal</option><option value="fcc">FCC — Free Claude Code</option><option value="claude-desktop">Claude Desktop Bridge</option></select>;
  return <div className={`assistant-chats runtime-${runtime}`}>
    <header className="assistant-runtime-toolbar"><button className="chat-icon-button" aria-label="Open navigation" title="Conversations & navigation" aria-expanded={navigation.open} aria-controls="chat-navigation" onClick={navigation.toggle}><ChatIcon name="menu" /></button><div className={`chat-assistant-mark ${runtime}`} aria-hidden="true">{showIndependent ? "C" : runtime === "pi" ? "π" : runtime === "fcc" ? "F" : "C"}</div>{selector}<span className="chat-header-status" role="status">{status.busy ? "Working" : status.connection}</span><span className="chat-header-brand">CloudTools</span></header>
    <ChatDrawerContent><label className="chat-drawer-runtime">Assistant {selector}</label><button disabled={piStatus.busy || claudeStatus.busy || desktopStatus.busy} onClick={() => { setVisitedClaude(true); setShowIndependent(v => !v); navigation.close(); }}>{showIndependent ? "Return to selected assistant" : "Independent Claude Code (advanced)"}</button></ChatDrawerContent>
    {showIndependent && <div role="status">Independent Claude Code — separate CLI integration</div>}
    <div hidden={showIndependent || runtime === "claude-desktop"}><PiAssistantPane mode={piMode} active={!showIndependent && runtime !== "claude-desktop"} onStatus={setPiStatus} /></div>
    {visitedDesktop && <div hidden={showIndependent || runtime !== "claude-desktop"}><ClaudeDesktopChats active={!showIndependent && runtime === "claude-desktop"} onStatus={setDesktopStatus} /></div>}
    {visitedClaude && <div hidden={!showIndependent}><ClaudeCodeChats active={showIndependent} onStatus={setClaudeStatus} /></div>}
  </div>;
}

function PiAssistantPane({ active, mode, onStatus }: { active: boolean; mode: "pi" | "fcc"; onStatus: (status: AssistantStatus) => void }) {
  const navigation = useChatNavigation();
  const [sessions, setSessions] = useState<Summary[]>([]);
  const [selected, setSelected] = useState<Conversation | null>(null);
  const [deleted, setDeleted] = useState<Deleted[]>([]);
  const [query, setQuery] = useState("");
  const [messageQuery, setMessageQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [connectedFile, setConnectedFile] = useState<string | null>(null);
  const [connectedCwd, setConnectedCwd] = useState("");
  const attachments = useChatAttachments("pi", selected?.summary.file || "", active);
  const [streaming, setStreaming] = useState(false);
  const [liveText, setLiveText] = useState("");
  const [composer, setComposer] = useState("");
  const [models, setModels] = useState<Array<{ provider: string; id: string }>>([]);
  const [thinkingLevels, setThinkingLevels] = useState<string[]>([]);
  const [thinking, setThinking] = useState("medium");
  const [currentModel, setCurrentModel] = useState("");
  const [commands, setCommands] = useState<Array<{ name: string; description?: string }>>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [sessionStats, setSessionStats] = useState<SessionStats | null>(null);
  const [rpcStatus, setRpcStatus] = useState("Not connected");
  const [preferences, setPreferences] = useState<ChatPreferences>(loadPreferences);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [migrationError, setMigrationError] = useState("");
  const [piPaths, setPiPaths] = useState<PiPaths>({ agentDir: "", sessionDir: "", nodePath: "" });
  const [pathError, setPathError] = useState("");
  const lastEvent = useRef(0);
  const listRequest = useRef(0);
  const selectionRequest = useRef(0);
  const sending = useRef(false);
  const selectedRef = useRef(selected);
  const connectedRef = useRef(connectedFile !== null || !!connectedCwd);
  connectedRef.current = connectedFile !== null || !!connectedCwd;
    const modeRef = useRef(mode);
  const modeEpoch = useRef(0);
  if (modeRef.current !== mode) ++modeEpoch.current;
  modeRef.current = mode;
  useEffect(() => { ++selectionRequest.current; setConnectedFile(null); setConnectedCwd(""); setStreaming(false); setLiveText(""); setRpcStatus(`${mode === "fcc" ? "FCC" : "Pi Normal"} not connected`); setModels([]); setActivity([]); lastEvent.current = 0; }, [mode]);
  selectedRef.current = selected;

  const refresh = useCallback(async (search = query) => {
    const request = ++listRequest.current;
    setLoading(true);
    setError("");
    try {
      const [items, trash] = await Promise.all([
        invoke<Summary[]>("pi_chats_list_conversations", { query: search || null }),
        invoke<Deleted[]>("pi_chats_list_deleted"),
      ]);
      if (request !== listRequest.current) return;
      setSessions(items);
      setDeleted(trash);
    } catch (e) { if (request === listRequest.current) setError(String(e)); }
    finally { if (request === listRequest.current) setLoading(false); }
  }, [query]);

  useEffect(() => {
    void invoke<PiPaths>("pi_chats_get_paths").then((paths) => setPiPaths(paths)).catch((e) => setPathError(String(e)));
  }, []);

  useEffect(() => {
    let disposed = false;
    void invoke<{ displayPreferences: Partial<ChatPreferences> }>("pi_chats_migrate_preferences").then((result) => {
      if (!disposed && !localStorage.getItem(PREFERENCES_KEY)) setPreferences(loadPreferences(result.displayPreferences));
    }).catch((e) => { if (!disposed) setMigrationError(String(e)); }).finally(() => { if (!disposed) setPreferencesReady(true); });
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    if (!preferencesReady) return;
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
    void invoke("pi_chats_draft_persistence", { enabled: preferences.saveDrafts }).catch((e) => setError(String(e)));
  }, [preferences, preferencesReady]);

  useEffect(() => {
    if (!preferencesReady) return;
    const timer = window.setTimeout(() => void refresh(query), 250);
    return () => window.clearTimeout(timer);
  }, [query, refresh, preferencesReady]);

  const openConversation = async (item: Summary) => {
    const request = ++selectionRequest.current;
    setError("");
    try {
      const [conversation, draft] = await Promise.all([
        invoke<Conversation>("pi_chats_get_conversation", { file: item.file }),
        invoke<string | null>("pi_chats_load_draft", { key: item.key, legacyKey: item.legacyKey || null }),
      ]);
      if (request !== selectionRequest.current) return;
      setSelected(conversation);
      setMessageQuery("");
      setComposer(draft || "");
      navigation.close();
    } catch (e) { if (request === selectionRequest.current) setError(String(e)); }
  };

  const rpc = useCallback(async (command: string, fields: Record<string, unknown> = {}) => {
    if (modeRef.current !== mode) throw new Error("Selected Pi/FCC runtime changed before submission");
    const epoch = modeEpoch.current;
    const result = await invoke<RpcResponse>("pi_chats_rpc", { command, fields: { ...fields, expectedRuntime: mode } });
    if (modeRef.current !== mode || epoch !== modeEpoch.current) throw new Error("Selected Pi/FCC runtime changed while awaiting the response");
    if (!result?.success) throw new Error(result?.error || `Pi RPC command failed: ${command}`);
    return result;
  }, [mode]);
  const assistant = useMemo(() => piAssistantAdapter(rpc), [rpc]);
  useEffect(() => {
    onStatus({ busy: busy || streaming, connection: rpcStatus, session: selected?.summary.sessionId || (selected ? "Selected conversation" : "No session") });
  }, [busy, streaming, rpcStatus, selected?.summary.sessionId, !!selected, onStatus]);

  const syncActiveConversation = useCallback(async () => {
    const requestedMode = modeRef.current, epoch = modeEpoch.current;
    const state = await invoke<Record<string, any>>("pi_chats_state");
    if (requestedMode !== modeRef.current || epoch !== modeEpoch.current) return;
    if (state.runtime !== requestedMode) throw new Error("Active Pi/FCC runtime changed; reconnect the selected assistant");
    const file = typeof state.sessionFile === "string" ? state.sessionFile : "";
    if (!file) return;
    setConnectedFile(file);
    setConnectedCwd(state.workspacePath || "");
    const conversation = await invoke<Conversation>("pi_chats_get_conversation", { file });
    if (requestedMode !== modeRef.current || epoch !== modeEpoch.current) return;
    const current = selectedRef.current;
    // Refresh the live transcript without replacing another conversation being read.
    if (!current || !current.summary.file || samePath(current.summary.file, file)) setSelected(conversation);
    const items = await invoke<Summary[]>("pi_chats_list_conversations", { query: null });
    if (requestedMode === modeRef.current && epoch === modeEpoch.current) setSessions(items);
  }, []);

  const connect = async (file: string | null, cwd: string, force = false) => {
    setBusy(true);
    setError("");
    setRpcStatus(`Connecting to ${mode === "fcc" ? "existing FCC" : "Pi Normal"}…`);
    try {
      await invoke("pi_chats_connect", { file, cwd, force, runtime: mode });
      const state = await invoke<Record<string, any>>("pi_chats_state");
      if (state.runtime !== mode || modeRef.current !== mode) throw new Error("Requested Pi/FCC runtime is no longer active");
      const actualFile = typeof state.sessionFile === "string" ? state.sessionFile : file;
      setConnectedFile(actualFile || null);
      setConnectedCwd(state.workspacePath || cwd);
      lastEvent.current = Math.max(0, ...((state.events || []).map((event: BridgeEvent) => Number(event.id) || 0)));
      setActivity((state.events || []).map((event: BridgeEvent) => ({ id: event.id, at: event.at, label: String(event.record?.event || event.record?.type || "event") })).slice(-200));
      const modelResponse = await rpc("get_available_models").catch(() => null);
      setModels(modelResponse?.data?.models || []);
      const levelsResponse = await rpc("get_available_thinking_levels").catch(() => null);
      const levels = levelsResponse?.data?.levels || levelsResponse?.data?.thinkingLevels || [];
      setThinkingLevels(levels.map((item: any) => typeof item === "string" ? item : item?.level).filter(Boolean));
      const stateResponse = await rpc("get_state").catch(() => null);
      const currentThinking = stateResponse?.data?.thinkingLevel;
      if (typeof currentThinking === "string") setThinking(currentThinking);
      const current = stateResponse?.data?.model;
      if (current?.provider && current?.id) setCurrentModel(`${current.provider}\u0000${current.id}`);
      const commandResponse = await rpc("get_commands").catch(() => null);
      setCommands(commandResponse?.data?.commands || []);
      const statsResponse = await rpc("get_session_stats").catch(() => null);
      setSessionStats(statsResponse?.data || null);
      // Pi's auto-compaction/retry setters persist global settings. Never issue them on connect.
      setRpcStatus(`Connected · ${mode === "fcc" ? "FCC" : "Pi Normal"} · ${state.sessionId || "Pi session"}`);
      if (actualFile) {
        const items = await invoke<Summary[]>("pi_chats_list_conversations", { query: null });
        const item = items.find((row) => samePath(row.file, actualFile));
        if (item) await openConversation(item);
        else setSelected((current) => current ? { ...current, summary: { ...current.summary, file: actualFile, sessionId: state.sessionId || "" } } : current);
        await refresh();
      }
    } catch (e) {
      setRpcStatus("Connection failed");
      setError(String(e));
    } finally { setBusy(false); }
  };

  const setPreference = <K extends keyof ChatPreferences>(key: K, value: ChatPreferences[K]) => {
    setPreferences((current) => ({ ...current, [key]: value }));
  };

  const choosePiPath = async (key: keyof PiPaths) => {
    const selectedPath = key === "nodePath"
      ? await open({ directory: false, multiple: false, defaultPath: piPaths[key], filters: [{ name: "Node executable", extensions: ["exe"] }] })
      : await open({ directory: true, multiple: false, defaultPath: piPaths[key] });
    if (typeof selectedPath === "string") setPiPaths((current) => ({ ...current, [key]: selectedPath }));
  };

  const savePiPaths = async () => {
    setPathError("");
    try {
      await invoke("pi_chats_set_paths", { agentDir: piPaths.agentDir, sessionDir: piPaths.sessionDir, nodePath: piPaths.nodePath });
      setRpcStatus("Pi paths saved; reconnect to apply them.");
      await refresh("");
    } catch (e) { setPathError(String(e)); }
  };

  const connectSelected = () => {
    if (!selected) return;
    void connect(selected.summary.file, selected.summary.cwd);
  };

  const newConversation = async () => {
    const directory = await open({ directory: true, multiple: false, title: "Choose a project folder for Pi" });
    if (typeof directory !== "string" || !directory) return;
    navigation.close();
    setSelected({ summary: { key: `new:${directory}`, file: "", cwd: directory, title: "New Pi conversation", updated: Date.now() / 1000, count: 0, sessionId: "", pinned: false }, messages: [] });
    setComposer("");
    await connect(null, directory);
  };

  useEffect(() => {
    if (!connectedFile && !connectedCwd) return;
    let stopped = false;
    let polling = false;
    const poll = async () => {
      if (polling || stopped) return;
      polling = true;
      try {
        const result = await invoke<{ events: BridgeEvent[]; latest: number }>("pi_chats_events", { since: lastEvent.current });
        if (stopped || modeRef.current !== mode) return;
        for (const item of result.events || []) {
          if (item.id <= lastEvent.current) continue;
          lastEvent.current = item.id;
          const record = item.record || {};
          const eventType = record.type === "event" ? record.event : record.type;
          if (eventType) setActivity((items) => [...items, { id: item.id, at: item.at, label: String(eventType) }].slice(-200));
          if (eventType === "agent_start") { setStreaming(true); setLiveText(""); }
          else if (eventType === "agent_end") { /* queued turns may still be running; wait for agent_settled */ }
          else if (eventType === "message_start") {
            const role = record.message?.role;
            if (role === "assistant") { setStreaming(true); setLiveText(""); }
          } else if (eventType === "message_update") {
            const update = record.assistantMessageEvent || {};
            if (update.type === "text_delta") setLiveText((text) => text + (update.delta || ""));
            else if (update.type === "text_end" && typeof update.content === "string") setLiveText(update.content);
          } else if (eventType === "agent_settled") {
            setStreaming(false);
            setLiveText("");
            await syncActiveConversation().catch((e) => setError(String(e)));
            void refresh();
          } else if (eventType === "session_start") {
            void syncActiveConversation().catch((e) => setError(String(e)));
          } else if (eventType === "session_info_changed" && record.name) {
            setSelected((current) => current ? { ...current, summary: { ...current.summary, title: record.name } } : current);
          } else if (eventType === "process_exit") {
            setRpcStatus("Pi RPC process exited");
            setStreaming(false);
          } else if (eventType === "bridge_error" || eventType === "extension_error") {
            setError(String(record.message || record.error || "Pi reported an error"));
          }
        }
        if (!stopped && result.latest > lastEvent.current) lastEvent.current = Math.max(lastEvent.current, result.latest - (result.events?.length || 0));
      } catch (e) {
        if (!stopped) setRpcStatus(`Bridge unavailable: ${String(e)}`);
      } finally { polling = false; }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 650);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [connectedFile, connectedCwd, mode, refresh, syncActiveConversation]);

  useEffect(() => {
    if (!preferencesReady) return;
    const key = selected?.summary.key || (connectedCwd ? `new:${connectedCwd}` : "");
    if (!key) return;
    const legacyKey = selected?.summary.legacyKey || null;
    const timer = window.setTimeout(() => {
      void invoke("pi_chats_save_draft", { key, legacyKey, draft: composer }).catch((e) => setError(String(e)));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [composer, selected?.summary.key, selected?.summary.legacyKey, connectedCwd, preferencesReady]);

  const send = async () => {
    const text = composer;
    const target = selectedRef.current;
    const matches = !!target && (connectedFile ? samePath(connectedFile, target.summary.file) : !target.summary.file && samePath(connectedCwd, target.summary.cwd));
    if ((!text.trim() && !attachments.pending.length) || attachments.busy || attachments.pending.some(a => a.status !== "ready") || busy || streaming || sending.current || !matches) return;
    sending.current = true;
    setError("");
    setComposer("");
    setSelected(current => current ? { ...current, messages: [...current.messages, { role: "user", text, timestamp: new Date().toISOString() }] } : current);
    setStreaming(true);
    setLiveText("");
    try {
      if (attachments.pending.length) await invoke("attachment_send", { runtime: "pi", expectedRuntime: mode, conversationId: target.summary.file, messageId: crypto.randomUUID(), attachmentIds: attachments.pending.map(a => a.id), message: text });
      else await assistant.send(text);
      await attachments.refresh();
    } catch (e) {
      setComposer(text);
      setSelected(current => current?.summary.file === target.summary.file ? target : current);
      setStreaming(false);
      setError(String(e));
    } finally { sending.current = false; void attachments.refresh(); }
  };

  const abort = async () => {
    try { await assistant.cancel(); }
    catch (e) { setError(String(e)); }
  };

  const setModel = async (value: string) => {
    const [provider, ...id] = value.split("\u0000");
    if (!provider || !id.length) return;
    try { await rpc("set_model", { provider, modelId: id.join("\u0000") }); setCurrentModel(value); }
    catch (e) { setError(String(e)); }
  };

  const rename = async () => {
    if (!selected) return;
    const title = window.prompt("Conversation title", selected.summary.title);
    if (title === null) return;
    setBusy(true);
    try {
      const clean = title.trim().slice(0, 180);
      if (!clean) return;
      if (samePath(connectedFile, selected.summary.file) || (!selected.summary.file && samePath(connectedCwd, selected.summary.cwd))) await rpc("set_session_name", { name: clean }).catch(() => null);
      if (selected.summary.file) await invoke("pi_chats_set_title", { file: selected.summary.file, title: clean });
      await refresh();
      await openConversation({ ...selected.summary, title: clean });
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };

  const pin = async () => {
    if (!selected) return;
    try {
      await invoke("pi_chats_pin", { file: selected.summary.file, pinned: !selected.summary.pinned });
      await refresh();
      await openConversation({ ...selected.summary, pinned: !selected.summary.pinned });
    } catch (e) { setError(String(e)); }
  };

  const remove = async () => {
    if (!selected) return;
    if (samePath(connectedFile, selected.summary.file)) { setError("Switch the shared Pi session to another conversation before deleting this one."); return; }
    setBusy(true);
    try {
      if (!(await confirmDialog(`Move “${selected.summary.title}” to recoverable deleted conversations?`, { title: "Delete conversation", kind: "warning", okLabel: "Delete", cancelLabel: "Cancel" }))) return;
      await invoke("pi_chats_delete_conversation", { file: selected.summary.file, title: selected.summary.title });
      setSelected(null);
      await refresh();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };

  const restore = async (item: Deleted) => {
    setBusy(true);
    try { await invoke("pi_chats_restore", { folder: item.folder }); await refresh(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };

  const exportSession = async (format: "html" | "txt") => {
    if (!selected) return;
    const destination = await save({
      defaultPath: `${selected.summary.title.replace(/[\\/:*?"<>|]/g, "_")}.${format}`,
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    });
    if (!destination) return;
    try { await invoke("pi_chats_export", { file: selected.summary.file, destination, format }); }
    catch (e) { setError(String(e)); }
  };

  const copyReply = async () => {
    const reply = [...(selected?.messages || [])].reverse().find((item) => item.role === "assistant" && item.text);
    if (reply) await navigator.clipboard.writeText(reply.text);
  };

  const runUtility = async (action: string) => {
    if ((busy || streaming) && !["find", "copy", "folder"].includes(action)) return;
    if (action === "new") { await newConversation(); return; }
    if (action === "restore") { if (deleted[0]) await restore(deleted[0]); else setError("There are no deleted conversations to restore."); return; }
    if (action === "find") { document.getElementById("pi-message-search")?.focus(); return; }
    if (action === "copy") { await copyReply(); return; }
    if (action === "export") { await exportSession("html"); return; }
    if (action === "folder") {
      if (selected) void invoke("open_folder", { path: selected.summary.cwd }).catch((e) => setError(String(e)));
      return;
    }
    if (action === "reload") {
      if (selected) {
        const targetFile = connectedFile || selected.summary.file || null;
        const targetCwd = connectedFile ? connectedCwd : selected.summary.cwd;
        void connect(targetFile, targetCwd, true);
      }
      return;
    }
    if (!["compact", "clone", "stats"].includes(action)) return;
    setBusy(true);
    setError("");
    try {
      if (action === "stats") {
        const response = await rpc("get_session_stats");
        setSessionStats(response.data || {});
      } else {
        const priorFile = connectedFile;
        await rpc(action);
        if (action === "clone") await new Promise((resolve) => window.setTimeout(resolve, 350));
        const state = await invoke<Record<string, any>>("pi_chats_state");
        const file = typeof state.sessionFile === "string" ? state.sessionFile : "";
        if (file && file !== priorFile) await syncActiveConversation();
        else if (file) setSelected(await invoke<Conversation>("pi_chats_get_conversation", { file }));
        await refresh();
      }
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!active || event.isComposing || event.defaultPrevented) return;
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "n") { event.preventDefault(); void newConversation(); }
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); navigation.show(); window.setTimeout(() => document.getElementById("pi-chat-search")?.focus(), 50); }
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && selected) { event.preventDefault(); document.getElementById("pi-message-search")?.focus(); }
      else if (event.key === "F2" && selected) { event.preventDefault(); void rename(); }
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r") { event.preventDefault(); if (selected && connectedRef.current) void runUtility("reload"); else void refresh(); }
      else if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.shiftKey && !navigation.open && (connectedFile || connectedCwd)) { event.preventDefault(); void send(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, navigation.open, selected, refresh, connectedFile, connectedCwd, composer, streaming, runUtility, newConversation, send]);

  const messages = useMemo(() => {
    const q = normalizeSearch(messageQuery.trim());
    return (selected?.messages || []).filter((item) => !q || normalizeSearch(item.text).includes(q));
  }, [selected, messageQuery]);
  const canUseRpc = connectedFile !== null || !!connectedCwd;
  const connectedToSelected = canUseRpc && (connectedFile ? samePath(connectedFile, selected?.summary.file) : selected?.summary.file === "");

  return <section className="pi-chats-page">
    <ChatDrawerContent active={active}>
      <div className="chat-library-actions"><button className="btn btn-primary" onClick={() => void newConversation()} disabled={busy}><ChatIcon name="new" />New chat</button><button className="chat-icon-button" title="Refresh conversations" aria-label="Refresh conversations" onClick={() => void refresh()} disabled={loading}>↻</button></div>
    <details className="pi-chat-preferences pi-chat-global-settings"><summary>Chat preferences <span>Appearance, drafts & installation paths</span></summary>
      <label>Message font <input type="number" min={11} max={22} value={preferences.fontSize} onChange={(event) => setPreference("fontSize", Math.max(11, Math.min(22, Number(event.target.value) || 13)))} /></label>
      <label><input type="checkbox" checked={preferences.enterSend} onChange={(event) => setPreference("enterSend", event.target.checked)} /> Enter sends (Shift+Enter makes a new line)</label>
      <p>Automatic compaction and retry are managed through Pi's own settings. CloudTools does not change them.</p>
      <label><input type="checkbox" checked={preferences.saveDrafts} onChange={(event) => setPreference("saveDrafts", event.target.checked)} /> Save drafts on this computer</label>
      <label><input type="checkbox" checked={preferences.showLog} onChange={(event) => setPreference("showLog", event.target.checked)} /> Show Pi activity events</label>
      <div className="pi-path-settings"><h4>Pi installation paths</h4>
        {(["agentDir", "sessionDir", "nodePath"] as const).map((key) => <div key={key} className="pi-path-field"><input aria-label={key} value={piPaths[key]} placeholder={key === "nodePath" ? "Node path (uses PATH if empty)" : `Pi ${key}`} onChange={(event) => setPiPaths((current) => ({ ...current, [key]: event.target.value }))} /><button className="btn btn-secondary" onClick={() => void choosePiPath(key)}>Browse…</button></div>)}
        <button className="btn btn-secondary" onClick={() => void savePiPaths()}>Save paths</button>{pathError && <p className="pi-chats-error">{pathError}</p>}
      </div>
    </details>
    <aside className="pi-chat-sidebar">
        <div className="pi-chat-library-heading"><strong>Conversations</strong><span>{sessions.length}</span></div>
        <input id="pi-chat-search" aria-label="Search conversations" className="pi-chat-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search titles, project paths, sessions…" />
        <div className="pi-chat-list" aria-label="Conversations">
          {sessions.map((item) => <button key={item.key} className={`pi-chat-row ${selected?.summary.file === item.file ? "selected" : ""}`} onClick={() => void openConversation(item)}>
            <span className="pi-chat-row-title">{item.pinned && <span aria-label="Pinned">📌 </span>}{item.title}</span>
            <span className="pi-chat-row-meta">{item.count} messages · {new Date(item.updated * 1000).toLocaleString()}</span>
            <span className="pi-chat-row-path">{item.cwd}</span>
          </button>)}
          {!loading && sessions.length === 0 && <p className="pi-chat-empty">No saved Pi conversations were found.</p>}
          {loading && <p className="pi-chat-empty">Scanning session files…</p>}
        </div>
        <details className="pi-chat-trash"><summary>Deleted conversations ({deleted.length})</summary>
          {deleted.map((item) => <div className="pi-chat-trash-row" key={item.folder}><span>{item.title || item.original}</span><button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void restore(item)}>Restore</button></div>)}
          {deleted.length === 0 && <p className="pi-chat-empty">No deleted conversations to restore.</p>}
        </details>
      </aside>
    </ChatDrawerContent>
    {error && <div className="pi-chats-error" role="alert">{error}</div>}
    {migrationError && <div className="pi-chats-error" role="alert">{migrationError}</div>}
    <div className="pi-chats-layout">
      <div className="pi-chat-main">
        {selected ? <>
          <div className="pi-chat-toolbar">
            <div className="pi-chat-title"><h3>{selected.summary.title}</h3><code>{selected.summary.cwd}</code><div className={`pi-rpc-status ${canUseRpc ? "connected" : ""}`}>{canUseRpc ? rpcStatus : "Read-only · Connect to continue"}</div></div>
            <details className="chat-conversation-menu"><summary aria-label="Conversation actions" title="Conversation actions">•••</summary><div className="pi-chat-actions">
              <button className="btn btn-primary btn-sm" onClick={connectSelected} disabled={busy || streaming}>{connectedToSelected ? "Connected" : mode === "fcc" ? "Continue in FCC" : "Continue in Pi Normal"}</button>
              <button className="btn btn-secondary btn-sm" onClick={() => void rename()} disabled={busy}>Rename</button>
              <button className="btn btn-secondary btn-sm" onClick={() => void pin()}>{selected.summary.pinned ? "Unpin" : "Pin"}</button>
              <button className="btn btn-secondary btn-sm" onClick={() => void copyReply()}>Copy last reply</button>
              <button className="btn btn-secondary btn-sm" onClick={() => void exportSession("html")}>Export HTML</button>
              <button className="btn btn-secondary btn-sm" onClick={() => void exportSession("txt")}>Export TXT</button>
              <button className="btn btn-danger btn-sm" onClick={() => void remove()} disabled={busy || samePath(connectedFile, selected.summary.file)}>Delete…</button>
            </div></details>
          </div>
          <input id="pi-message-search" aria-label="Search in this conversation" className="pi-chat-search pi-message-search" value={messageQuery} onChange={(event) => setMessageQuery(event.target.value)} placeholder="Search in this conversation…" />
          <ChatTranscript identity={selected.summary.key} active={active}>
            {messages.map((message, index) => <ChatMessage key={`${index}-${message.timestamp || ""}`} role={message.role} assistant={mode === "fcc" ? "FCC" : "Pi Normal"} text={message.text} meta={[message.model, message.timestamp ? new Date(message.timestamp).toLocaleString() : ""].filter(Boolean).join(" · ")} fontSize={preferences.fontSize} />)}
            {connectedToSelected && streaming && <ChatMessage role="assistant" assistant={mode === "fcc" ? "FCC" : "Pi Normal"} streaming text={liveText} fontSize={preferences.fontSize} />}
            {messages.length === 0 && !streaming && <div className="pi-chat-empty pi-chat-welcome"><h3>{messageQuery ? "No matching messages" : "A fresh start with Pi"}</h3><p>{messageQuery ? "Try a different search." : "Ask a question, explore an idea, or build something together."}</p></div>}
          </ChatTranscript><AttachmentHistory controller={attachments} />
          {connectedToSelected && sessionStats && <details className="pi-chat-inspector"><summary>Session statistics</summary><p>{sessionStats.userMessages ?? 0} user · {sessionStats.assistantMessages ?? 0} assistant · {sessionStats.toolCalls ?? 0} tool calls</p><p>Tokens: {Number(sessionStats.tokens?.total || 0).toLocaleString()} (in {Number(sessionStats.tokens?.input || 0).toLocaleString()} · out {Number(sessionStats.tokens?.output || 0).toLocaleString()}) · reported cost: ${Number(sessionStats.cost || 0).toFixed(4)}</p>{sessionStats.contextUsage?.contextWindow && <p>Context: {sessionStats.contextUsage.percent ?? 0}% of {Number(sessionStats.contextUsage.contextWindow).toLocaleString()} tokens</p>}</details>}
          {preferences.showLog && activity.length > 0 && <details className="pi-chat-inspector"><summary>Pi activity ({activity.length})</summary><div className="pi-chat-activity">{activity.slice(-80).map((item) => <div key={item.id}><time>{item.at ? new Date(item.at).toLocaleTimeString() : ""}</time> {item.label}</div>)}</div></details>}
          {connectedToSelected ? <ChatComposer attachments={attachments} value={composer} onChange={setComposer} onSend={() => void send()} onStop={() => void abort()} assistant={mode === "fcc" ? "FCC" : "Pi Normal"} active={active} disabled={busy} streaming={streaming} enterSend={preferences.enterSend} hint={preferences.saveDrafts ? "Draft saved on this computer" : "Draft persistence is off"}>
              <select aria-label="Model" value={currentModel} onChange={(event) => void setModel(event.target.value)}>
                <option value="">Model: current</option>{models.map((model) => <option key={`${model.provider}:${model.id}`} value={`${model.provider}\u0000${model.id}`}>{model.provider} / {model.id}</option>)}
              </select>
              <select aria-label="Thinking level" value={thinking} onChange={(event) => { setThinking(event.target.value); void rpc("set_thinking_level", { level: event.target.value }).catch((e) => setError(String(e))); }} disabled={!thinkingLevels.length}>
                {(thinkingLevels.length ? thinkingLevels : ["off", "minimal", "low", "medium", "high", "xhigh", "max"]).map((level) => <option key={level} value={level}>{level}</option>)}
              </select>
              <select aria-label="Pi utilities" value="" onChange={(event) => { if (event.target.value) void runUtility(event.target.value); }} disabled={busy || streaming}>
                <option value="">Pi utilities…</option><option value="reload">Reload Pi</option><option value="compact">Compact conversation</option><option value="clone">Clone conversation</option><option value="stats">Refresh statistics</option><option value="folder">Open project folder</option><option value="find">Find in conversation</option><option value="copy">Copy last reply</option><option value="export">Export HTML</option><option value="restore">Restore most recently deleted</option><option value="new">New conversation in another folder</option>
              </select>
              <select aria-label="Pi command" value="" onChange={(event) => { if (event.target.value) setComposer((value) => `${value}${value && !value.endsWith(" ") ? " " : ""}/${event.target.value} `); }}>
                <option value="">Insert command…</option>{commands.map((command) => <option key={command.name} value={command.name}>/{command.name}</option>)}
              </select>
          </ChatComposer> : <footer className="pi-chat-footer">This transcript is read-only. Choose <strong>{mode === "fcc" ? "Continue in FCC" : "Continue in Pi Normal"}</strong> from conversation actions to switch the existing shared Pi session.</footer>}
        </> : <div className="pi-chat-empty pi-chat-welcome"><div className="chat-welcome-mark" aria-hidden="true">π</div><div className="page-eyebrow">PI · YOUR WORKSPACE ASSISTANT</div><h3>What would you like to work on?</h3><p>A question, an idea, a project. Start with a workspace, or find a conversation in the menu.</p><button className="chat-empty-composer" onClick={() => void newConversation()} disabled={busy}><span>Choose a workspace to message Pi…</span><ChatIcon name="new" /></button><p className="pi-rpc-status">Your conversations stay on this computer.</p></div>}
      </div>
    </div>
  </section>;
}
