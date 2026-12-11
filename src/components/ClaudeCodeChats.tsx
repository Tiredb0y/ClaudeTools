import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { claudeCodeAdapter, claudeCodeRequest } from "../lib/assistantRuntime";
import { ChatDrawerContent, useChatNavigation } from "./ChatNavigation";
import { useChatAttachments, AttachmentHistory } from "./ChatAttachments";
import { ChatComposer, ChatIcon, ChatMessage, ChatTranscript } from "./ChatPrimitives";
import type { AssistantStatus } from "../lib/assistantRuntime";

type Session = { id: string; title: string; workspace: string; sessionId?: string; status: string; error?: string; deltas: number; partialText?: string; tools?: { id: string; tool: string; status: string }[]; messages: { role: string; text: string }[] };
type Approval = { id: string; tool: string; input: unknown; expires: number; session: string };
type Snapshot = { selected: string; sessions: Session[]; running: boolean; pid: number | null; liveText: string; approvals: Approval[]; profile: string; installation: { installed: boolean; authenticated?: boolean; version?: string; error?: string } };

export default function ClaudeCodeChats({ active, onStatus }: { active: boolean; onStatus: (status: AssistantStatus) => void }) {
  const navigation = useChatNavigation();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mutation = useRef(false);
  const revision = useRef(0);
  const mounted = useRef(true);
  const selected = snapshot?.sessions.find((s) => s.id === snapshot.selected);
  const draft = drafts[snapshot?.selected || ""] || "";
  const attachments = useChatAttachments("claude-code", selected?.id || "", active);
  const connection = snapshot?.installation.authenticated ? "Authenticated" : snapshot?.installation.authenticated === false ? "Authentication required" : snapshot?.installation.installed ? "Check connection" : "CLI unavailable";
  useEffect(() => { onStatus({ busy: busy || !!snapshot?.running, connection, session: selected?.status || "No session" }); }, [busy, snapshot?.running, connection, selected?.status, onStatus]);
  const poll = useCallback(async () => {
    const version = ++revision.current;
    const next = await claudeCodeRequest<Snapshot>("snapshot");
    if (mounted.current && !mutation.current && version === revision.current) setSnapshot(next);
  }, []);
  useEffect(() => {
    mounted.current = true;
    let pending = true;
    const tick = async () => {
      if (pending || mutation.current) return;
      pending = true;
      try { await poll(); } catch (e) { if (mounted.current) setError(String(e)); }
      finally { pending = false; }
    };
    const version = ++revision.current;
    void claudeCodeRequest<Snapshot>("probe").then((next) => { if (mounted.current && version === revision.current) setSnapshot(next); }).catch((e) => { if (mounted.current) setError(String(e)); }).finally(() => { pending = false; });
    const timer = window.setInterval(() => void tick(), 700);
    return () => { mounted.current = false; window.clearInterval(timer); };
  }, [poll]);
  const act = async (action: string, input: Record<string, unknown> = {}) => {
    if (mutation.current) return;
    mutation.current = true; ++revision.current; setBusy(true); setError("");
    try { setSnapshot(await claudeCodeRequest<Snapshot>(action, input)); }
    catch (e) { setError(String(e)); }
    finally { mutation.current = false; setBusy(false); }
  };
  const create = async () => {
    const workspace = await open({ directory: true, multiple: false, title: "Choose a workspace for Claude Code" });
    if (typeof workspace === "string") { await act("create", { workspace }); navigation.close(); }
  };
  const configure = async () => {
    const executable = await open({ multiple: false, title: "Select the official Claude Code CLI (not Claude Desktop)", filters: [{ name: "Claude Code executable", extensions: ["exe"] }] });
    if (typeof executable === "string") await act("configure", { executable });
  };
  const send = async () => {
    if ((!draft.trim() && !attachments.pending.length) || attachments.busy || attachments.pending.some(a => a.status !== "ready") || !selected || !snapshot?.installation.authenticated || busy || snapshot?.running || mutation.current) return;
    const id = selected.id;
    mutation.current = true; ++revision.current; setBusy(true); setError("");
    try {
      setSnapshot(attachments.pending.length ? await invoke<Snapshot>("attachment_send", { runtime: "claude-code", conversationId: id, messageId: crypto.randomUUID(), attachmentIds: attachments.pending.map(a => a.id), message: draft }) : await claudeCodeAdapter.send(draft) as Snapshot);
      await attachments.refresh();
      setDrafts((all) => ({ ...all, [id]: "" }));
    } catch (e) { setError(String(e)); }
    finally { mutation.current = false; setBusy(false); void attachments.refresh(); }
  };
  const cancel = async () => {
    if (mutation.current) return;
    mutation.current = true; ++revision.current; setBusy(true); setError("");
    try { setSnapshot(await claudeCodeAdapter.cancel() as Snapshot); }
    catch (e) { setError(String(e)); }
    finally { mutation.current = false; setBusy(false); }
  };
  // Keyboard submission belongs to this composer, including after runtime switches.
  return <section className="pi-chats-page claude-code-chats">
    <ChatDrawerContent active={active}><div className="chat-library-actions"><button className="btn btn-primary" disabled={busy || snapshot?.running} onClick={() => void create()}><ChatIcon name="new" />New chat</button><button className="chat-icon-button" title="Check connection" aria-label="Check connection" disabled={busy || snapshot?.running} onClick={() => void act("probe")}>↻</button></div>
    <details className="pi-chat-preferences"><summary>Runtime & permissions</summary><p>Claude Code uses an isolated profile: <code>{snapshot?.profile || "Loading…"}</code>. Authentication is never copied from Desktop or another profile. Use an authorized Claude Code login for this profile, then choose Check connection.</p><p>Built-in tools, hooks, slash commands, and inherited MCP servers are disabled. Each exposed MCP operation requires a separate approval below; requests expire after two minutes. Shell commands run with your Windows account's authority and can access outside the workspace. Review the entire command before approving. Pi task delegation is disabled; Pi status tools attach to the existing Bridge only.</p><p>Claude Code history stays in its own local store. Drafts stay in memory. Cancel terminates this run's process tree and retains partial text. A stopped or uncertain prompt is never replayed automatically.</p><button className="btn btn-secondary" disabled={busy || snapshot?.running} onClick={() => void configure()}>Choose Claude Code executable…</button>{snapshot?.installation.error && <p>{snapshot.installation.error}</p>}</details>
    <aside className="pi-chat-sidebar"><div className="pi-chat-library-heading"><strong>Claude Code conversations</strong><span>{snapshot?.sessions.length || 0}</span></div><div className="pi-chat-list">{snapshot?.sessions.map((session) => <button key={session.id} className={`pi-chat-row ${session.id === selected?.id ? "selected" : ""}`} aria-current={session.id === selected?.id ? "true" : undefined} disabled={busy || snapshot.running} onClick={() => { void act("select", { id: session.id }); navigation.close(); }}><span className="pi-chat-row-title">{session.title}</span><span className="pi-chat-row-meta">{session.status}</span><span className="pi-chat-row-path" title={session.workspace}>{session.workspace}</span></button>)}{!snapshot?.sessions.length && <p className="pi-chat-empty">Your Claude conversations will appear here.</p>}</div></aside></ChatDrawerContent>
    {error && <div className="pi-chats-error" role="alert">{error}</div>}
    <div className="pi-chats-layout"><div className="pi-chat-main">{selected ? <>
        <div className="pi-chat-toolbar"><div className="pi-chat-title"><h3>{selected.title}</h3><code>{selected.workspace}</code><div className="pi-rpc-status">{connection} · {selected.status} · {snapshot?.installation.version || "Claude Code CLI"}<details className="chat-session-details"><summary>Session details</summary><p>{selected.sessionId || "Not started"} · {selected.deltas} text deltas{snapshot?.pid ? ` · Process ${snapshot.pid}` : ""}</p></details></div></div></div>
        {selected.error && <div className="pi-chats-error" role="alert">{selected.error}</div>}
        <ChatTranscript identity={selected.id} active={active}>{selected.messages.map((message, index) => <ChatMessage role={message.role} assistant="Claude Code" text={message.text} key={index} />)}{snapshot?.running && <ChatMessage role="assistant" assistant="Claude Code" streaming text={snapshot.liveText} />}{!selected.messages.length && !snapshot?.running && <div className="pi-chat-empty pi-chat-welcome"><div className="chat-welcome-mark claude-code" aria-hidden="true">C</div><div className="page-eyebrow">CLAUDE CODE · YOUR CODING ASSISTANT</div><h3>Room for your next idea.</h3><p>Explore your project, work through a problem, or build something new.</p>{!snapshot?.installation.authenticated && <p className="chat-auth-notice">{connection}. Open the menu to check your runtime settings.</p>}</div>}</ChatTranscript><AttachmentHistory controller={attachments} />
        {!!selected.tools?.length && <details className="pi-chat-preferences" open={snapshot?.running}><summary>Tool activity ({selected.tools.length})</summary>{selected.tools.map((tool) => <p key={tool.id}><code>{tool.tool}</code> · {tool.status}</p>)}</details>}
        {!!snapshot?.approvals.length && <div className="claude-code-approvals" aria-label="Claude Code permission requests">{snapshot.approvals.map((approval) => <article className="claude-code-approval" key={approval.id}><strong>Allow this operation once? {approval.tool}</strong><p>{approval.tool === "shell_execute" ? "Shell access is not sandboxed. This exact command runs with your account's full authority." : "Review the exact tool arguments and workspace before approving."} Expires {new Date(approval.expires).toLocaleTimeString()}.</p><pre>{JSON.stringify(approval.input, null, 2)}</pre><div className="pi-chat-actions"><button className="btn btn-danger" disabled={busy} onClick={() => void act("approve", { id: approval.id, allow: false })}>Deny</button><button className="btn btn-secondary" disabled={busy} onClick={() => void act("approve", { id: approval.id, allow: true })}>Allow once</button></div></article>)}</div>}
        <ChatComposer attachments={attachments} value={draft} onChange={value => setDrafts(all => ({ ...all, [selected.id]: value }))} onSend={() => void send()} onStop={() => void cancel()} assistant="Claude Code" active={active} disabled={busy} sendDisabled={!snapshot?.installation.authenticated} streaming={!!snapshot?.running} hint={snapshot?.approvals.length ? "Waiting for your tool approval" : "Each tool operation needs your approval"} />
      </> : <div className="pi-chat-empty pi-chat-welcome"><div className="chat-welcome-mark claude-code" aria-hidden="true">C</div><div className="page-eyebrow">CLAUDE CODE</div><h3>Make space for your next idea.</h3><p>Start in a project folder. Your Claude conversations stay separate from Pi.</p><button className="chat-empty-composer" disabled={busy} onClick={() => void create()}><span>Choose a workspace to message Claude…</span><ChatIcon name="new" /></button><p className="chat-auth-notice">{connection}</p></div>}</div>
    </div>
  </section>;
}
