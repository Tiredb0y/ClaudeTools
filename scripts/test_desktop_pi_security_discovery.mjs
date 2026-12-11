// Headless schema-2 fixtures. This is not Claude Desktop/model or cross-account evidence.
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm, mkdir, symlink } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFileSync } from 'node:child_process';
import { validPipe } from '../desktop-pi-extension/discovery.mjs';
const helper = fileURLToPath(new URL('../desktop-pi-extension/package/server/bridge-pipe-client.exe', import.meta.url));
const context = JSON.parse(execFileSync(helper, ['context'], { windowsHide: true, timeout: 5000, encoding: 'utf8' }));
const owner = JSON.parse(execFileSync(helper, ['metadata', String(process.pid)], { windowsHide: true, timeout: 5000, encoding: 'utf8' }));
const directory = await mkdtemp(path.join(os.tmpdir(), 'cloudtools-security-discovery-'));
const registrations = path.join(directory, `session-${context.sessionId}-${context.logonSid}`);
await mkdir(registrations);
const servers = new Set(); const names = new Set(); const checks = []; let stderr = ''; let symlinkCheck = 'NOT TESTED';
const env = { ...process.env, CLOUDTOOLS_BRIDGE_DISCOVERY_DIR: directory };
for (const name of ['PI_BRIDGE_PIPE', 'PI_BRIDGE_ID', 'PI_BRIDGE_INSTANCE']) delete env[name];
const client = new Client({ name: 'security-discovery-fixture', version: '1.0.0' });
const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../desktop-pi-extension/package/server/index.mjs', import.meta.url))], env, stderr: 'pipe' });
transport.stderr?.on('data', d => { stderr += d; });
const record = (bridgeId = randomUUID(), instanceId = randomUUID()) => ({ schema: 2, bridgeId, instanceId, pipeName: `\\\\.\\pipe\\CloudTools.PiDesktop.v2.${bridgeId}.${instanceId}`, sessionId: context.sessionId, logonSid: context.logonSid, serverPid: process.pid, serverCreated: owner.created });
const publish = async (r, content = JSON.stringify(r)) => { const name = `${r.bridgeId}.${r.instanceId}.json`; await writeFile(path.join(registrations, name), content); names.add(name); return name; };
const fixture = async (options = {}) => {
 const r = record(options.bridgeId); if (options.wrongPid) r.serverPid++; if (options.wrongCreated) r.serverCreated = '1'; assert(validPipe.test(r.pipeName), JSON.stringify({ pipe: r.pipeName, regex: validPipe.source }));
 const requests = []; const sockets = new Set();
 const server = net.createServer(socket => {
  sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {}); let text = '';
  socket.on('data', data => {
   text += data.toString('utf8'); if (!text.includes('\n')) return; const request = JSON.parse(text.slice(0, text.indexOf('\n'))); requests.push(request);
   assert.equal(request.bridgeId, r.bridgeId); assert.equal(request.instanceId, r.instanceId);
   socket.end(JSON.stringify({ ok: true, bridgeId: r.bridgeId, instanceId: options.wrongInstance ? randomUUID() : r.instanceId,
    result: request.tool === 'get_pi_bridge_status' ? { applicationAvailable: true, bridgeAvailable: true, pendingMessages: 0, manualRetrievalRequired: true, fixtureId: r.bridgeId } : { messages: [] } }) + '\n');
  });
 });
 await new Promise((resolve, reject) => { server.once('error', reject); server.listen(r.pipeName, resolve); });
 servers.add(server); if (options.publish !== false) await publish(r);
 const stop = async () => { if (!servers.has(server)) return; for (const s of sockets) s.destroy(); await new Promise(resolve => server.close(resolve)); servers.delete(server); };
 return { record: r, requests, stop };
};
const call = async () => { const r = await client.callTool({ name: 'get_pi_bridge_status', arguments: {} }); return { error: !!r.isError, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) }; };
const disconnected = r => { assert.equal(r.error, true); assert.match(r.data, /disconnected/); };
try {
 await client.connect(transport); assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), ['get_pending_pi_messages', 'get_pi_bridge_status', 'send_reply_to_pi']); checks.push('exactly three tools');
 disconnected(await call()); checks.push('empty discovery fails closed');
 await publish(record()); disconnected(await call()); checks.push('stale registration rejected');
 for (const option of ['wrongPid', 'wrongCreated']) { const peer = await fixture({ [option]: true }); disconnected(await call()); assert.equal(peer.requests.length, 0); await peer.stop(); } checks.push('OS server PID and creation time verified before sending any JSON');
 const wrong = await fixture({ wrongInstance: true }); disconnected(await call()); await wrong.stop(); checks.push('mismatched response instance rejected');
 const a = await fixture(); let r = await call(); assert.equal(r.error, false); assert.equal(r.data.fixtureId, a.record.bridgeId); checks.push('one valid endpoint selected with matching request/response instance IDs');
 await publish(record(), '{'); await publish(record(), ' '.repeat(2049));
 await publish({ ...record(), schema: 1 }); await publish({ ...record(), sessionId: context.sessionId + 1 }); await publish({ ...record(), logonSid: 'S-1-5-5-999-999' });
 await publish({ ...record(), pipeName: '\\\\.\\pipe\\OtherNamespace' });
 const mismatched = record(); await publish({ ...mismatched, instanceId: randomUUID() }, JSON.stringify(mismatched));
 const dirRecord = record(); await mkdir(path.join(registrations, `${dirRecord.bridgeId}.${dirRecord.instanceId}.json`)); names.add(`${dirRecord.bridgeId}.${dirRecord.instanceId}.json`);
 r = await call(); assert.equal(r.data.fixtureId, a.record.bridgeId); checks.push('malformed oversized legacy wrong-session wrong-logon foreign-namespace mismatched-file and directory records rejected');
 const linked = await fixture({ publish: false }); const target = path.join(directory, 'link-target.txt'); await writeFile(target, JSON.stringify(linked.record));
 try { const name = `${linked.record.bridgeId}.${linked.record.instanceId}.json`; await symlink(target, path.join(registrations, name)); names.add(name); r = await call(); assert.equal(r.data.fixtureId, a.record.bridgeId); symlinkCheck = 'PASS'; }
 catch (e) { if (e.code !== 'EPERM') throw e; }
 await linked.stop();
 const b = await fixture(); r = await call(); assert.equal(r.error, true); assert.match(r.data, /Multiple CloudTools bridges/); checks.push('two live bridges fail closed without queue access');
 await b.stop(); r = await call(); assert.equal(r.data.fixtureId, a.record.bridgeId); checks.push('singleton recovery ignores stale record');
 assert(a.requests.some(q => q.client?.extensionVersion === '0.1.3' && q.client.toolsListed === true)); checks.push('0.1.3 tools-listed metadata');
 await a.stop(); disconnected(await call()); const restarted = await fixture({ bridgeId: a.record.bridgeId }); r = await call(); assert.equal(r.data.fixtureId, a.record.bridgeId); checks.push('same durable bridge restarts with new endpoint instance');
 await restarted.stop(); const foreign = await fixture(); r = await call(); assert.equal(r.error, true); assert.match(r.data, /Refusing to retarget/); assert(foreign.requests.every(q => q.tool === 'get_pi_bridge_status')); checks.push('bound extension cannot silently switch to another bridge');
 while (names.size < 65) await publish(record(), '{}'); r = await call(); assert.equal(r.error, true); assert.match(r.data, /Too many/); checks.push('bounded registration count fails closed');
 await foreign.stop(); assert.equal(stderr, '');
} finally {
 await client.close(); for (const server of servers) await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(JSON.stringify({ status: 'PASS', packagedMcpServer: true, realWindowsNamedPipes: true, actualDesktop: false, modelEvidence: false, osAclEvidence: false, osServerIdentityVerified: true, productionDiscoveryTouched: false, genuineQueueTouched: false, temporaryDirectoryRemoved: true, symlinkCheck, context: { sessionId: context.sessionId, logonSid: context.logonSid }, checks }, null, 2));
