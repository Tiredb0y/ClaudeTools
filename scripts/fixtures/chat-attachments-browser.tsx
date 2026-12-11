import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatComposer } from '../../src/components/ChatPrimitives';
import { AttachmentHistory, useChatAttachments, type ChatAttachment } from '../../src/components/ChatAttachments';
import '../../src/components/PiChats.css';

type Entry = ChatAttachment & { bytes: number[] };
const entries: Entry[] = [], calls: any[] = [];
let held: (() => void) | undefined;
const fixture = (window as any).attachmentFixture = {
  entries, calls, paths: [] as string[], delay: false, release: () => held?.(), drop: undefined,
  async invoke(command: string, args: any) {
    calls.push({ command, ...args });
    if (command === 'plugin:dialog|open') return fixture.paths;
    if (command !== 'attachment_request') throw new Error('Unexpected browser fixture IPC');
    const { action, runtime, conversationId, input } = args;
    const scoped = entries.filter(a => a.runtime === runtime && a.conversationId === conversationId);
    if (action === 'list') return scoped.map(({ bytes, ...meta }) => ({ ...meta }));
    if (action === 'import' || action === 'import_path') {
      if (fixture.delay) { fixture.delay = false; await new Promise<void>(resolve => { held = resolve; }); }
      const name = input.name || input.path.split(/[\\/]/).pop();
      if (name === 'bad.exe') throw new Error('Unsupported format (browser fixture)');
      const bytes = input.bytes || Array.from(new TextEncoder().encode('picker\n\nسلام'));
      const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)))).map(n => n.toString(16).padStart(2, '0')).join('');
      const found = scoped.find(a => !a.messageId && a.sha256 === sha256);
      if (found) return found;
      const entry: Entry = { id: crypto.randomUUID(), runtime, conversationId, originalFilename: name, size: bytes.length, mime: name.endsWith('.png') ? 'image/png' : 'text/plain', sha256, messageId: null, status: 'ready', createdAt: new Date().toISOString(), bytes };
      entries.push(entry); return entry;
    }
    const entry = scoped.find(a => a.id === input.id);
    if (!entry) throw new Error('Outside browser fixture conversation');
    if (action === 'remove') { if (entry.messageId) throw new Error('Retained'); entries.splice(entries.indexOf(entry), 1); return true; }
    if (action === 'preview') return entry.mime === 'image/png' ? { mime: entry.mime, data: btoa(String.fromCharCode(...entry.bytes)) } : { mime: entry.mime, text: new TextDecoder().decode(new Uint8Array(entry.bytes)) };
    throw new Error('Unexpected fixture action');
  }
};
function App() {
  const [runtime, setRuntime] = useState('pi'), [conversation, setConversation] = useState('a');
  const [disabled, setDisabled] = useState(false), [streaming, setStreaming] = useState(false), [draft, setDraft] = useState('');
  const attachments = useChatAttachments(runtime, conversation, true);
  fixture.controller = attachments;
  return <main className="pi-chat-main" style={{ height: '100vh', width: '100%', background: '#16181d', color: '#eee' }}>
    <nav aria-label="Fixture controls"><select aria-label="Runtime" value={runtime} onChange={e => setRuntime(e.target.value)}><option value="pi">Pi Normal/FCC shared</option><option value="claude-code">Claude Code independent</option><option value="desktop">Desktop</option></select><button onClick={() => setConversation(conversation === 'a' ? 'b' : 'a')}>Switch conversation</button><button onClick={() => setDisabled(!disabled)}>Toggle disabled</button><button onClick={() => setStreaming(!streaming)}>Toggle streaming</button><button onClick={() => { for (const a of attachments.pending) { const e = entries.find(e => e.id === a.id)!; e.messageId = crypto.randomUUID(); e.status = 'uncertain'; } void attachments.refresh(); }}>Retain uncertain</button><output>{runtime}:{conversation}</output></nav>
    <section style={{ flex: 1, minHeight: 0 }}><h1>Attachment browser fixture</h1><p>Real shared composer and hook; mock IPC. No provider or native acceptance.</p><AttachmentHistory controller={attachments} /></section>
    <ChatComposer assistant="fixture" value={draft} onChange={setDraft} onSend={() => { calls.push({ sent: draft, ids: attachments.pending.map(a => a.id) }); }} onStop={() => setStreaming(false)} disabled={disabled} streaming={streaming} attachments={attachments} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<App />);
