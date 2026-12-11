import { AttachmentDrop, AttachmentPreview, type AttachmentController } from "./ChatAttachments";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { openUrl } from "@tauri-apps/plugin-opener";

export function ChatIcon({ name }: { name: "menu" | "new" | "send" | "stop" | "copy" | "down" }) {
  const paths = { menu: "M4 6h16M4 12h16M4 18h16", new: "M12 5v14M5 12h14", send: "M12 19V5m-6 6 6-6 6 6", stop: "M7 7h10v10H7z", copy: "M9 9h11v11H9z M15 5V3H3v12h2", down: "M12 4v16m-6-6 6 6 6-6" };
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState("");
  useEffect(() => { if (state) { const timer = window.setTimeout(() => setState(""), 2200); return () => window.clearTimeout(timer); } }, [state]);
  return <button className="chat-copy-button" title={label} aria-label={label} onClick={() => void navigator.clipboard.writeText(text).then(() => setState("Copied")).catch(() => setState("Copy failed"))}><ChatIcon name="copy" /><span role="status">{state || label}</span></button>;
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [text, setText] = useState("");
  useEffect(() => { setText(ref.current?.textContent || ""); }, [children]);
  return <div className="chat-code-block"><div className="chat-code-toolbar"><span>Code</span><CopyButton text={text} label="Copy code" /></div><pre ref={ref} dir="ltr" tabIndex={0}>{children}</pre></div>;
}

export function ChatMarkdown({ text }: { text: string }) {
  const [linkError, setLinkError] = useState("");
  return <div className="chat-markdown" dir="auto"><ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { ignoreMissing: true }]]} components={{
    pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
    table: ({ children }) => <div className="chat-table-scroll" tabIndex={0}><table>{children}</table></div>,
    a: ({ href, children }) => <a href={href} onClick={event => { event.preventDefault(); if (href && /^https?:\/\//i.test(href)) void openUrl(href).catch(error => setLinkError(String(error))); else setLinkError("Only HTTP and HTTPS links can be opened from chat."); }}>{children}</a>,
    img: ({ alt }) => <span className="chat-image-label">[Image: {alt || "image"}]</span>,
  }}>{text}</ReactMarkdown>{linkError && <p role="alert">{linkError}</p>}</div>;
}

export function ChatMessage({ role, assistant, text, meta, streaming, fontSize }: { role: string; assistant: string; text: string; meta?: string; streaming?: boolean; fontSize?: number }) {
  return <article className={`pi-chat-message ${role}`} dir="auto" style={fontSize ? { fontSize } : undefined}>
    <div className="pi-chat-message-head"><span>{role === "assistant" ? assistant : role === "user" ? "You" : role}{meta && <small> · {meta}</small>}{streaming && <span className="chat-generating" role="status"> · Responding</span>}</span>{!!text && <CopyButton text={text} label="Copy message" />}</div>
    {role === "user" ? <div className="chat-markdown chat-user-text" dir="auto" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", tabSize: 4 }}>{text}</div> : text ? <ChatMarkdown text={text} /> : <span className="chat-waiting" role="status">Waiting for {assistant}…</span>}
  </article>;
}

export function ChatTranscript({ children, identity, active = true }: { children: ReactNode; identity: string; active?: boolean }) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [away, setAway] = useState(false);
  const bottom = () => { if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight; following.current = true; setAway(false); };
  useLayoutEffect(() => { following.current = true; setAway(false); if (active) bottom(); }, [identity]);
  useLayoutEffect(() => { if (active && following.current && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight; }, [children, active]);
  useEffect(() => {
    const observer = new ResizeObserver(() => { if (active && following.current && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight; });
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [active]);
  return <div className="chat-transcript-shell"><div className="pi-chat-transcript" ref={viewport} aria-label="Messages" tabIndex={0} onScroll={() => { const el = viewport.current; if (el) { following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; setAway(!following.current); } }}><div className="chat-reading-column" ref={content}>{children}</div></div>{away && <button className="chat-jump-button" onClick={bottom} title="Jump to latest message" aria-label="Jump to latest message"><ChatIcon name="down" /></button>}</div>;
}

export function ChatComposer({ value, onChange, onSend, onStop, assistant, disabled, sendDisabled, streaming, enterSend = true, children, hint, active = true, attachments }: { value: string; onChange: (value: string) => void; onSend: () => void; onStop: () => void; assistant: string; disabled?: boolean; sendDisabled?: boolean; streaming: boolean; enterSend?: boolean; children?: ReactNode; hint?: string; active?: boolean; attachments?: AttachmentController }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (!active || !ref.current) return;
    ref.current.style.height = "0px";
    ref.current.style.height = `${Math.min(180, Math.max(56, ref.current.scrollHeight))}px`;
  }, [value, active]);
  const attachmentBlocked = !!attachments && (attachments.busy || (attachments.runtime !== "desktop" && attachments.pending.some(a => a.status !== "ready")));
  const importEnabled = !disabled && !streaming && !!attachments?.active;
  const canSend = !!value.trim() || !!attachments?.pending.length;
  return <footer className="pi-chat-composer" onDragOver={event => { if (importEnabled && attachments) event.preventDefault(); }} onDrop={event => { if (importEnabled && attachments && event.dataTransfer.files.length) { event.preventDefault(); void attachments.importFiles(Array.from(event.dataTransfer.files)); } }} onPaste={event => { const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith("image/")); if (importEnabled && attachments && images.length) { event.preventDefault(); void attachments.importFiles(images); } }}><div className="chat-composer-surface">
    {attachments && <><AttachmentDrop controller={{ ...attachments, active: importEnabled }} /><AttachmentPreview controller={attachments} />{!!attachments.pending.length && <ul className="chat-attachment-list" aria-label="Attached files">{attachments.pending.map(a => <li key={a.id}><button type="button" className="chat-attachment-name" onClick={() => void attachments.inspect(a)} title={`${a.mime} · SHA-256 ${a.sha256}`}><span>{a.originalFilename}</span><small>{(a.size / 1024).toFixed(1)} KiB · {a.status}</small></button>{!a.messageId && <button type="button" disabled={disabled || attachments.busy} aria-label={`Remove ${a.originalFilename}`} onClick={() => void attachments.remove(a.id)}>×</button>}</li>)}</ul>}{attachments.busy && <p role="status">Processing attachments…</p>}{attachments.error && <p role="alert" className="chat-attachment-error">{attachments.error}</p>}{attachmentBlocked && !attachments.busy && <p role="status">An earlier attachment submission has an uncertain outcome. It is retained and will not be replayed automatically.</p>}</>}
    <textarea ref={ref} aria-label={`Message ${assistant}`} dir="auto" value={value} onChange={event => onChange(event.target.value)} onKeyDown={event => {
      if (event.nativeEvent.isComposing || !active || event.key !== "Enter") return;
      if (!event.shiftKey && (enterSend || event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); if (!disabled && !sendDisabled && !attachmentBlocked && !streaming && canSend) onSend(); }
    }} placeholder={`Message ${assistant}…`} rows={2} disabled={disabled} />
    <div className="pi-chat-send-row"><div className="pi-chat-controls">{attachments && <button type="button" className="chat-icon-button" aria-label="Attach files" title={attachments.runtime === "desktop" ? "Attach PNG/JPEG, PDF or UTF-8 documents (4 files / 3 MiB total)" : "Attach PNG/JPEG or UTF-8 documents (4 files / 3 MiB total)"} disabled={disabled || streaming || attachments.busy || !attachments.conversationId} onClick={() => void attachments.pick()}><ChatIcon name="new" /></button>}{children}</div>{streaming ? <button className="chat-submit-button chat-stop-button" aria-label={`Stop ${assistant} response`} title="Stop response" onClick={onStop} disabled={disabled}><ChatIcon name="stop" /></button> : <button className="chat-submit-button" aria-label="Send" title={enterSend ? "Send message (Enter)" : "Send message (Ctrl+Enter)"} onClick={onSend} disabled={disabled || sendDisabled || attachmentBlocked || !canSend}><ChatIcon name="send" /></button>}</div>
  </div><div className="chat-composer-hint"><span>{hint}</span><span>{enterSend ? "Shift+Enter for a new line" : "Ctrl+Enter to send"}</span></div></footer>;
}
