import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';
// MCP content blocks retain exact message/conversation correlation without host paths.
export function pendingContent(result) {
  if (!Array.isArray(result?.messages)) throw new Error('Invalid pending attachment response');
  const summary = { ...result, messages: result.messages.map(m => ({ ...m, attachments: (m.attachments || []).map(({ data, text, safeStorageName, ...meta }) => meta) })) };
  const content = [{ type: 'text', text: JSON.stringify(summary) }];
  for (const message of result.messages) {
    for (const a of message.attachments || []) {
      if (a.messageId !== message.messageId || a.conversationId !== message.conversationId || typeof a.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(a.id) || typeof a.data !== 'string' || a.data.length > 1_398_104) throw new Error('Attachment correlation or size mismatch');
      const bytes = Buffer.from(a.data, 'base64');
      if (!bytes.length || bytes.length > 1_048_576 || bytes.toString('base64') !== a.data || bytes.length !== a.size || createHash('sha256').update(bytes).digest('hex') !== a.sha256) throw new Error('Attachment integrity mismatch');
      content.push({ type: 'text', text: JSON.stringify({ messageId: message.messageId, conversationId: message.conversationId, attachmentId: a.id, filename: a.originalFilename, mimeType: a.mime, sha256: a.sha256, untrustedUserContent: true }) });
      if (['image/png', 'image/jpeg'].includes(a.mime)) content.push({ type: 'image', mimeType: a.mime, data: a.data });
      else {
        const resource = { uri: `cloudtools-attachment://${encodeURIComponent(message.conversationId)}/${encodeURIComponent(message.messageId)}/${a.id}`, mimeType: a.mime };
        if (a.mime === 'application/pdf') resource.blob = a.data;
        else if (['text/plain', 'text/markdown', 'text/csv', 'application/json'].includes(a.mime)) resource.text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        else throw new Error('Unsupported queued attachment content');
        content.push({ type: 'resource', resource });
      }
    }
  }
  return content;
}
