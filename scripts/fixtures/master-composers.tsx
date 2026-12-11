import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import PiChats from '../../src/components/PiChats';
import { ChatNavigationContext } from '../../src/components/ChatNavigation';
import '../../src/components/PiChats.css';

const summary = { key: 'pi-fixture', file: 'C:/fixture/sessions/pi.jsonl', cwd: 'C:/fixture/workspace', title: 'Pi fixture conversation', updated: 1, count: 0, sessionId: 'pi-fixture', pinned: false };
const conversation = { summary, messages: [] as any[] };
const session = { id: 'independent-fixture', title: 'Independent fixture', workspace: 'C:/fixture/workspace', status: 'idle', deltas: 0, messages: [] as any[] };
const claude = { selected: session.id, sessions: [session], running: false, pid: null, liveText: '', approvals: [], profile: 'BROWSER_MOCK_ONLY', installation: { installed: true, authenticated: true, version: 'mock' } };
const desktop = { conversations: [{ id: 'desktop-fixture', title: 'Desktop fixture', createdAt: new Date().toISOString() }], messages: [] as any[], pipeName: '', extensionConnected: false, setup: { state: 'Extension Installed', installedVersion: 'mock' } };
const entries: any[] = [];
let mode = 'pi', latest = 0;
const events: any[] = [];
const fixture = (window as any).masterFixture = {
  calls: [] as any[], entries, desktop, claude, holdEnqueue: false,
  async invoke(command: string, args: any = {}) {
    fixture.calls.push({ command, args: structuredClone(args) });
    if (command === 'fixture:open') return args.options.directory ? 'C:/fixture/workspace' : ['C:/fixture/probe.txt'];
    if (command === 'pi_chats_list_conversations') return [summary];
    if (command === 'pi_chats_list_deleted') return [];
    if (command === 'pi_chats_get_conversation') return structuredClone(conversation);
    if (command === 'pi_chats_load_draft') return null;
    if (command === 'pi_chats_get_paths') return { agentDir: 'C:/fixture', sessionDir: 'C:/fixture/sessions', nodePath: '' };
    if (command === 'pi_chats_migrate_preferences') return { displayPreferences: {} };
    if (['pi_chats_draft_persistence', 'pi_chats_save_draft'].includes(command)) return true;
    if (command === 'pi_chats_connect') { mode = args.runtime; return { state: {} }; }
    if (command === 'pi_chats_state') return { runtime: mode, sessionFile: summary.file, workspacePath: summary.cwd, sessionId: 'pi-fixture', state: { model: { id: 'mock', provider: 'mock' }, thinkingLevel: 'medium' } };
    if (command === 'pi_chats_events') return { events: events.filter(e => e.id > args.since), latest };
    if (command === 'pi_chats_rpc') {
      if (args.fields.expectedRuntime !== mode) throw new Error('Fixture runtime mismatch');
      if (['set_auto_compaction','set_auto_retry'].includes(args.command)) throw new Error('Unexpected persistent settings RPC');
      if (args.command === 'prompt') { conversation.messages.push({ role: 'user', text: args.fields.message }); events.push({ id: ++latest, record: { type: 'agent_settled' } }); }
      return { success: true, data: args.command === 'get_available_models' ? { models: [] } : args.command === 'get_messages' ? { messages: conversation.messages } : {} };
    }
    if (command === 'claude_code_request') {
      if (args.action === 'send') session.messages.push({ role: 'user', text: args.input.message });
      return structuredClone(claude);
    }
    if (command === 'desktop_pi_bridge_request') {
      if (args.action === 'enqueue') {
        const input = args.input;
        if (!desktop.messages.some(m => m.messageId === input.messageId)) desktop.messages.push({ ...input, createdAt: new Date().toISOString(), response: null, respondedAt: null, retrievedAt: null });
        for (const entry of entries.filter(e => input.attachmentIds.includes(e.id))) { entry.messageId = input.messageId; entry.status = 'submitted'; }
        if (fixture.holdEnqueue) { fixture.holdEnqueue = false; throw new Error('Synthetic uncertain enqueue; no automatic replay'); }
      }
      return structuredClone(desktop);
    }
    if (command === 'attachment_request') {
      const scoped = entries.filter(e => e.runtime === args.runtime && e.conversationId === args.conversationId);
      if (args.action === 'list') return structuredClone(scoped);
      if (args.action === 'import_path') {
        const item = { id: crypto.randomUUID(), runtime: args.runtime, conversationId: args.conversationId, originalFilename: 'probe.txt', size: 8, mime: 'text/plain', sha256: 'a'.repeat(64), messageId: null, status: 'ready', createdAt: new Date().toISOString() }; entries.push(item); return structuredClone(item);
      }
      if (args.action === 'remove') { const i = entries.findIndex(e => e.id === args.input.id); entries.splice(i, 1); return true; }
      throw new Error('Unimplemented mock attachment action');
    }
    if (command === 'attachment_send') {
      for (const e of entries.filter(e => args.attachmentIds.includes(e.id))) { e.messageId = args.messageId; e.status = 'submitted'; }
      if (args.runtime === 'pi') { if (args.expectedRuntime !== mode) throw new Error('Fixture attachment runtime mismatch'); conversation.messages.push({ role: 'user', text: args.message }); events.push({ id: ++latest, record: { type: 'agent_settled' } }); return { success: true }; }
      session.messages.push({ role: 'user', text: args.message }); return structuredClone(claude);
    }
    throw new Error('Unexpected browser-only fixture IPC: ' + command);
  }
};
localStorage.setItem('cloudtools-desktop-bridge-selected', 'desktop-fixture');
function App() {
  const [open, setOpen] = useState(false), [container, setContainer] = useState<HTMLDivElement | null>(null);
  return <ChatNavigationContext.Provider value={{ open, toggle: () => setOpen(v => !v), close: () => setOpen(false), show: () => setOpen(true), container }}><div style={{ height: '100vh', color: '#eee', background: '#16181d', display: 'flex', flexDirection: 'column' }}><aside hidden={!open} ref={setContainer} style={{ position: 'absolute', zIndex: 99, background: '#222', width: 320, maxHeight: '90vh', overflow: 'auto' }}><button onClick={() => setOpen(false)}>Close fixture drawer</button></aside><PiChats /></div></ChatNavigationContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<App />);
