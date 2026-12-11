// Invoked by the Rust native-pipe test; uses the packaged MCP server and real Windows IPC.
import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const manifest=JSON.parse(readFileSync(new URL('../desktop-pi-extension/manifest.json',import.meta.url),'utf8'));
const archive=fileURLToPath(new URL(`../desktop-pi-extension/pi-chats-message-bridge-${manifest.version}.mcpb`,import.meta.url));
const zipCheck=spawnSync('python',['-c',"import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert sorted(z.namelist())==['manifest.json','server/bridge-pipe-client.exe','server/index.mjs'],z.namelist()",archive],{encoding:'utf8',windowsHide:true,timeout:15000});
assert.equal(zipCheck.status,0,zipCheck.stderr||String(zipCheck.error||'Unexpected MCPB archive members'));
const client = new Client({name:'desktop-bridge-acceptance-fixture',version:'1.0.0'});
const transport = new StdioClientTransport({ command:process.execPath, args:[new URL('../desktop-pi-extension/package/server/index.mjs', import.meta.url).pathname.replace(/^\/(\w:)/,'$1')], env:{...process.env}, stderr:'pipe' });
let stderr=''; transport.stderr?.on('data', d=>stderr+=d);
const call=async(name,args={})=>{const r=await client.callTool({name,arguments:args});return {error:!!r.isError,content:r.content,data:JSON.parse(r.content[0].text.startsWith('{')?r.content[0].text:JSON.stringify(r.content[0].text))};};
try {
 await client.connect(transport);
 assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),['get_pending_pi_messages','get_pi_bridge_status','send_reply_to_pi']);
 const status=await call('get_pi_bridge_status');assert.equal(status.error,false,JSON.stringify(status));assert.equal(status.data.applicationAvailable,true);
 const retrieved=await call('get_pending_pi_messages');const {messages}=retrieved.data;assert.equal(messages.length,1);assert(messages[0].content.includes('سلام'));
 const [a]=messages;const wrongConversation=randomUUID();
 const png=retrieved.content.find(c=>c.type==='image');assert.equal(png.mimeType,'image/png');assert.equal(createHash('sha256').update(Buffer.from(png.data,'base64')).digest('hex'),a.attachments[0].sha256);
 const resources=retrieved.content.filter(c=>c.type==='resource').map(c=>c.resource);assert.equal(resources.length,3);assert.equal(resources[0].text,'untrusted fixture\n\nسلام');assert.match(resources[1].text,/# Untrusted/);assert.match(Buffer.from(resources[2].blob,'base64').toString('utf8'),/^%PDF/);
 assert(resources.every(r=>r.uri.includes(a.messageId)&&r.uri.includes(a.conversationId)));assert(a.attachments.every(x=>!('data' in x)&&!('text' in x)&&!('safeStorageName' in x)));
 assert.equal((await call('send_reply_to_pi',{messageId:a.messageId,conversationId:wrongConversation,content:'wrong'})).error,true);
 const reply={messageId:a.messageId,conversationId:a.conversationId,content:'Synthetic IPC fixture reply سلام\n🙂 "quoted"'};
 assert.equal((await call('send_reply_to_pi',reply)).error,false);
 assert.equal((await call('send_reply_to_pi',reply)).data.duplicate,true);
 assert.equal((await call('send_reply_to_pi',{...reply,content:'overwrite'})).error,true);
 assert.equal((await call('get_pending_pi_messages',{unexpected:'argument'})).error,true);
 const next=await call('get_pending_pi_messages');assert.equal(next.data.messages.length,1);const b=next.data.messages[0];assert.notEqual(a.conversationId,b.conversationId);assert.equal(next.content.find(c=>c.type==='image').mimeType,'image/jpeg');const docs=next.content.filter(c=>c.type==='resource').map(c=>c.resource);assert.equal(docs[0].text,'name,value\nfixture,42');assert.equal(JSON.parse(docs[1].text).fixture,true);
 assert.equal((await call('send_reply_to_pi',{messageId:b.messageId,conversationId:b.conversationId,content:'Synthetic second conversation reply'})).error,false);
 assert.equal((await call('get_pending_pi_messages')).data.messages.length,0);
 const unknown=await client.callTool({name:'fs_read_file',arguments:{}});assert.equal(unknown.isError,true);
 console.log(JSON.stringify({passed:true,actualNamedPipe:true,packagedMcpServer:true,actualDesktop:false,modelEvidence:false,checks:['exact three archive members; debug symbols excluded','FIXTURE attachment bytes: PNG/JPEG, UTF-8 TXT/MD/CSV/JSON and PDF resources; exact correlation and SHA','exact three tools','native queue retrieval','Unicode JSON','two conversation correlation','cross-chat denial','idempotent identical reply','conflicting duplicate denial','unknown tool/argument denial']}));
} finally { await client.close(); }
assert.equal(stderr,'');
