import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
export type ChatAttachment = { id: string; originalFilename: string; mime: string; size: number; sha256: string; runtime: string; conversationId: string; messageId: string | null; createdAt: string; status: string };
type Preview = { mime: string; data?: string; text?: string; detail?: string; name: string };
export function useChatAttachments(runtime: string, conversationId: string, active: boolean) {
  const key = `${runtime}\0${conversationId}`;
  const current = useRef(key); current.current = key;
  const [state, setState] = useState<{ key: string; items: ChatAttachment[] }>({ key, items: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const locked = useRef(false);
  const request = useCallback(<T,>(action: string, input: Record<string, unknown> = {}) => invoke<T>("attachment_request", { action, runtime, conversationId, input }), [runtime, conversationId]);
  const refresh = useCallback(async () => {
    if (!conversationId) { setState({ key, items: [] }); return; }
    const items = await request<ChatAttachment[]>("list");
    if (current.current === key) setState({ key, items });
  }, [key, conversationId, request]);
  useEffect(() => { setError(""); setPreview(undefined); void refresh().catch(e => { if (current.current === key) setError(String(e)); }); }, [refresh, key]);
  const process = async (jobs: (() => Promise<unknown>)[]) => {
    if (!conversationId || !active || locked.current) return;
    locked.current = true; setBusy(true); setError("");
    const failures: string[] = [];
    try { for (const job of jobs) { if (current.current !== key) break; try { await job(); } catch (e) { failures.push(String(e)); } } }
    finally { locked.current = false; setBusy(false); await refresh().catch(e => failures.push(String(e))); if (current.current === key) setError(failures.join("\n")); }
  };
  const importPaths = (paths: string[]) => process(paths.length > 4 ? [async () => { throw new Error("Select at most 4 files per message"); }] : paths.map(path => () => request("import_path", { path })));
  const importFiles = (files: File[]) => process(files.length > 4 ? [async () => { throw new Error("Select at most 4 files per message"); }] : files.map(file => async () => {
    if (!file.size || file.size > 1024 * 1024) throw new Error(`${file.name}: each attachment must contain 1 byte to 1 MiB`);
    const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
    if (current.current === key) await request("import", { name: file.name, bytes });
  }));
  const pick = async () => {
    try { const paths = await open({ multiple: true, directory: false, title: "Attach files", filters: [{ name: "Images and documents", extensions: ["png", "jpg", "jpeg", "txt", "md", "csv", "json", ...(runtime === "desktop" ? ["pdf"] : [])] }] });
      if (paths && current.current === key) await importPaths(typeof paths === "string" ? [paths] : paths);
    } catch (e) { if (current.current === key) setError(String(e)); }
  };
  const items = state.key === key ? state.items : [];
  const pending = items.filter(a => runtime === "desktop" ? a.status !== "submitted" : !a.messageId);
  return { runtime, conversationId, active, items, pending, busy, error, preview, closePreview: () => setPreview(undefined), pick, importPaths, importFiles, refresh,
    remove: (id: string) => process([() => request("remove", { id })]),
    inspect: async (a: ChatAttachment) => { try { const p = await request<Omit<Preview, "name">>("preview", { id: a.id }); if (current.current === key) setPreview({ ...p, name: a.originalFilename }); } catch (e) { if (current.current === key) setError(String(e)); } },
  };
}
export type AttachmentController = ReturnType<typeof useChatAttachments>;
export function AttachmentDrop({ controller }: { controller: AttachmentController }) {
  const latest = useRef(controller); latest.current = controller;
  useEffect(() => {
    if (!controller.active || !controller.conversationId) return;
    let stopped = false; let unlisten: (() => void) | undefined;
    void getCurrentWebview().onDragDropEvent(event => {
      if (!stopped && latest.current.active && event.payload.type === "drop") void latest.current.importPaths(event.payload.paths);
    }).then(stop => { if (stopped) stop(); else unlisten = stop; }).catch(() => {});
    return () => { stopped = true; unlisten?.(); };
  }, [controller.active, controller.conversationId]);
  return null;
}
export function AttachmentPreview({ controller }: { controller: AttachmentController }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const preview = controller.preview;
  useEffect(() => { if (preview && dialog.current && !dialog.current.open) dialog.current.showModal(); }, [preview]);
  if (!preview) return null;
  return <dialog className="chat-attachment-preview" ref={dialog} onClose={controller.closePreview} onCancel={controller.closePreview} aria-label={`Preview ${preview.name}`}><div className="chat-attachment-preview-head"><strong>{preview.name}</strong><button type="button" autoFocus onClick={() => dialog.current?.close()} aria-label="Close attachment preview">Close</button></div>{preview.data && preview.mime.startsWith("image/") ? <img alt={preview.name} src={`data:${preview.mime};base64,${preview.data}`} /> : preview.text !== undefined ? <pre dir="auto">{preview.text}</pre> : <p>{preview.detail}</p>}</dialog>;
}
export function AttachmentHistory({ controller }: { controller: AttachmentController }) {
  const items = controller.items.filter(a => a.messageId);
  if (!items.length) return null;
  return <details className="chat-attachment-history"><summary>Retained message attachments ({items.length})</summary>{items.some(a => a.status === "uncertain") && <p role="status">An earlier submission has an uncertain outcome. Content is retained; no automatic replay is performed.</p>}{items.map(a => <button type="button" key={a.id} onClick={() => void controller.inspect(a)}><span>{a.originalFilename}</span><small>{a.mime} · {a.size.toLocaleString()} bytes · {a.status} · message {a.messageId}</small></button>)}</details>;
}
