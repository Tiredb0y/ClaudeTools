import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChatDrawerContent, useChatNavigation } from "./ChatNavigation";
import { useChatAttachments, AttachmentHistory } from "./ChatAttachments";
import { ChatComposer, ChatIcon, ChatMessage, ChatTranscript } from "./ChatPrimitives";
import type { AssistantStatus } from "../lib/assistantRuntime";

type Conversation = { id: string; title: string; createdAt: string };
type Message = { messageId: string; conversationId: string; content: string; createdAt: string; response: string | null; respondedAt: string | null; retrievedAt: string | null };
type Snapshot = { conversations: Conversation[]; messages: Message[]; pipeName: string; extensionConnected: boolean; extensionClient?: { toolsListed?: boolean; extensionVersion?: string }; setup?: { state: string; detail?: string; version?: string; installationType?: string; installedVersion?: string }; error?: string };
const request = <T,>(action: string, input: Record<string, unknown> = {}) => invoke<T>("desktop_pi_bridge_request", { action, input });
type RetainedSubmission = { messageId: string; conversationId: string; content: string; attachmentIds: string[] };
const SELECTED = "cloudtools-desktop-bridge-selected";

export default function ClaudeDesktopChats({ active, onStatus }: { active: boolean; onStatus: (status: AssistantStatus) => void }) {
  const navigation = useChatNavigation();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [selectedId, setSelectedId] = useState(() => localStorage.getItem(SELECTED) || "");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mutation = useRef(false);
  const version = useRef(0);
  const retry = useRef<{ messageId: string; conversationId: string; content: string; attachmentIds: string[] } | null>(null);
  const attachments = useChatAttachments("desktop", selectedId, active);
  const selected = snapshot?.conversations.find(c => c.id === selectedId);
  const messages = snapshot?.messages.filter(m => m.conversationId === selectedId) || [];
  const waiting = messages.find(m => m.response === null);
  const draft = drafts[selectedId] || "";
  const setupState = snapshot?.setup?.state || "Bridge Starting";
  const connection = error ? "Error" : snapshot?.extensionConnected ? waiting ? "Waiting for Claude" : "Connected" : setupState === "Extension Installed" ? "Disconnected" : setupState;
  useEffect(() => { onStatus({ busy, connection, session: waiting ? "Waiting for Claude" : "Ready" }); }, [busy, connection, !!waiting, onStatus]);
  const refresh = useCallback(async () => {
    if (mutation.current) return;
    const v = ++version.current;
    try { const next = await request<Snapshot>("snapshot"); if (v === version.current) { setSnapshot(next); setError(next.error || ""); } }
    catch (e) { if (v === version.current) setError(String(e)); }
  }, []);
  useEffect(() => { void refresh(); const t = window.setInterval(() => void refresh(), 1500); return () => { ++version.current; window.clearInterval(t); }; }, [refresh]);
  const select = (id: string) => { setSelectedId(id); localStorage.setItem(SELECTED, id); navigation.close(); };
  const create = async () => {
    if (mutation.current) return; mutation.current = true; ++version.current; setBusy(true); setError("");
    try { const c = await request<{ id: string }>("create"); select(c.id); }
    catch (e) { setError(String(e)); }
    finally { mutation.current = false; setBusy(false); void refresh(); }
  };
  const retainedSubmission = (() => { try { const r = JSON.parse(localStorage.getItem(`cloudtools-desktop-submission-${selectedId}`) || "null"); return r && r.conversationId === selectedId && typeof r.content === "string" && typeof r.messageId === "string" && Array.isArray(r.attachmentIds) && r.attachmentIds.length <= 4 && r.attachmentIds.every((id: unknown) => typeof id === "string") ? r as RetainedSubmission : null; } catch { return null; } })();
  const retryRetained = async () => {
    if (!retainedSubmission || busy || attachments.busy || mutation.current) return;
    const submission = retainedSubmission;
    mutation.current = true; ++version.current; setBusy(true); setError("");
    try { await request("enqueue", submission); localStorage.removeItem(`cloudtools-desktop-submission-${submission.conversationId}`); retry.current = null; setDrafts(all => all[submission.conversationId] === submission.content ? { ...all, [submission.conversationId]: "" } : all); }
    catch (e) { setError(String(e)); }
    finally { mutation.current = false; setBusy(false); void refresh(); void attachments.refresh(); }
  };
  const send = async () => {
    if (!selected || (!draft.trim() && !attachments.pending.length) || attachments.busy || waiting || mutation.current) return;
    const attachmentIds = attachments.pending.map(a => a.id);
    const content = draft;
    // Persist the submission ID before IPC. An uncertain retry reuses this exact ID and body.
    const key = `cloudtools-desktop-submission-${selected.id}`;
    let submission = retry.current;
    if (!submission || submission.conversationId !== selected.id || submission.content !== content || JSON.stringify(submission.attachmentIds) !== JSON.stringify(attachmentIds)) {
      try { submission = JSON.parse(localStorage.getItem(key) || "null"); } catch { submission = null; }
      if (!submission || submission.conversationId !== selected.id || submission.content !== content || JSON.stringify(submission.attachmentIds) !== JSON.stringify(attachmentIds)) submission = { messageId: crypto.randomUUID(), conversationId: selected.id, content, attachmentIds };
    }
    try { localStorage.setItem(key, JSON.stringify(submission)); } catch { setError("Cannot persist the submission ID. Enable local storage before sending."); return; }
    retry.current = submission; mutation.current = true; ++version.current; setBusy(true); setError("");
    try { await request("enqueue", submission); setDrafts(all => ({ ...all, [selected.id]: "" })); localStorage.removeItem(key); retry.current = null; }
    catch (e) { setError(String(e)); }
    finally { mutation.current = false; setBusy(false); void refresh(); void attachments.refresh(); }
  };
  return <section className="pi-chats-page claude-desktop-chats">
    <ChatDrawerContent active={active}>
      <div className="chat-library-actions"><button className="btn btn-primary" disabled={busy} onClick={() => void create()}><ChatIcon name="new" />New chat</button><button className="chat-icon-button" aria-label="Refresh Desktop bridge" onClick={() => void refresh()}>↻</button></div>
      <details className="pi-chat-preferences"><summary>Bridge setup</summary><p role="status">{connection}</p><p>{snapshot?.setup?.detail || "CloudTools detects Desktop, stages its bridge and opens the official installation confirmation automatically."}</p><p>{snapshot?.setup?.installationType} {snapshot?.setup?.version} · Bridge extension {snapshot?.setup?.installedVersion || "not verified"}</p><button className="btn btn-secondary" onClick={() => void request("install").then(() => refresh()).catch(e => setError(String(e)))}>Open official extension installer</button><p>No pipe copying or JSON configuration is needed. Close extra CloudTools sessions if the extension reports multiple active bridges.</p><p>In a Desktop chat, enable this extension and ask: “Retrieve my pending Pi messages, answer each one, and send each response back with send_reply_to_pi using its original IDs.”</p><p>Desktop must initiate retrieval. This bridge cannot inject prompts, stream Desktop output, stop Desktop inference, or read other Pi history. Only messages sent in this mode are shared. Existing Desktop login supplies model access.</p></details>
      <aside className="pi-chat-sidebar"><div className="pi-chat-library-heading"><strong>Claude Desktop conversations</strong><span>{snapshot?.conversations.length || 0}</span></div><div className="pi-chat-list">{snapshot?.conversations.map(c => <button key={c.id} className={`pi-chat-row ${c.id === selectedId ? "selected" : ""}`} aria-current={c.id === selectedId ? "true" : undefined} disabled={busy} onClick={() => select(c.id)}><span className="pi-chat-row-title">{c.title}</span><span className="pi-chat-row-meta">{snapshot.messages.some(m => m.conversationId === c.id && m.response === null) ? "Waiting for Claude" : "Ready"}</span></button>)}</div></aside>
    </ChatDrawerContent>
    {error && <div className="pi-chats-error" role="alert">{error}</div>}
    <div className="pi-chats-layout"><div className="pi-chat-main">{selected ? <>
      <div className="pi-chat-toolbar"><div className="pi-chat-title"><h3>{selected.title}</h3><div className="pi-rpc-status" role="status">{connection} · {waiting ? waiting.retrievedAt ? "Waiting for Claude · message retrieved" : "Pending · retrieve in Claude Desktop" : messages.length ? "Response received" : "Ready"}</div></div></div>
      <ChatTranscript identity={selectedId} active={active}>{messages.flatMap(m => [<ChatMessage key={m.messageId} role="user" assistant="Claude Desktop" text={m.content} meta={new Date(m.createdAt).toLocaleString()} />, ...(m.response !== null ? [<ChatMessage key={`${m.messageId}-reply`} role="assistant" assistant="Claude Desktop" text={m.response} meta={m.respondedAt ? new Date(m.respondedAt).toLocaleString() : undefined} />] : [])])}{!messages.length && <div className="pi-chat-empty pi-chat-welcome"><h3>Message Claude Desktop.</h3><p>Send here, then ask Claude Desktop to retrieve and answer your pending Pi messages. Responses return to this conversation.</p></div>}{waiting && <p className="pi-chat-empty" role="status">{Date.now() - Date.parse(waiting.createdAt) > 15 * 60 * 1000 ? "Still waiting after 15 minutes. Check the extension connection and retry retrieval in Desktop; the queued message has not been replayed. " : "Waiting for Claude. "}Ask Claude Desktop to retrieve pending Pi messages and send a reply. Your queued message survives app restarts.</p>}</ChatTranscript><AttachmentHistory controller={attachments} />
      {retainedSubmission && <div className="chat-attachment-error" role="status">A previous enqueue outcome is uncertain. Retry preserves its exact text, IDs and attachment order; it does not initiate Desktop inference.<button type="button" className="btn btn-secondary" disabled={busy || attachments.busy} onClick={() => void retryRetained()}>Retry exact retained submission</button></div>}
      <ChatComposer attachments={attachments} value={draft} onChange={value => setDrafts(all => ({ ...all, [selectedId]: value }))} onSend={() => void send()} onStop={() => {}} assistant="Claude Desktop" active={active} disabled={busy} sendDisabled={!!waiting || attachments.pending.some(a => a.status !== "ready")} streaming={false} hint={snapshot?.extensionConnected ? "Retrieve and reply in Claude Desktop" : "Extension disconnected · you can still queue a message"} />
    </> : <div className="pi-chat-empty pi-chat-welcome"><h3>Claude Desktop message bridge</h3><p>Use your existing Desktop session. Send a message here, then ask Claude Desktop to retrieve and reply through the extension.</p><button className="btn btn-primary" disabled={busy} onClick={() => void create()}>New Desktop chat</button><button className="btn btn-secondary" onClick={navigation.show}>Bridge setup</button><p>{connection}</p></div>}</div></div>
  </section>;
}
