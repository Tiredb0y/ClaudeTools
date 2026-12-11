// Pure in-memory contract tests. No real filesystem/profile, network, child process, bridge or model is exposed to the candidate code.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { transform } from '../mcp-server/node_modules/esbuild/lib/main.js';
const root = path.resolve(import.meta.dirname, '..');
const out = path.resolve(root, '.build/master-contracts', process.argv[2] || 'attempt-1');
await mkdir(out, { recursive: true });
const checks = [], result = { passed: false, actualDesktop: false, modelEvidence: false, nativeRuntimeEvidence: false, checks };
try {
  const source = await readFile(path.join(root, 'mcp-server/src/agentBridge.ts'), 'utf8');
  const code = (await transform(source + '\nexport { AgentBridge, piLaunchTarget };', { loader: 'ts', format: 'cjs', logLevel: 'silent' })).code;
  const present = new Set();
  const fixtureRoot = path.resolve('IN_MEMORY_FIXTURE');
  const env = { USERPROFILE: fixtureRoot, LOCALAPPDATA: path.join(fixtureRoot, 'local'), APPDATA: path.join(fixtureRoot, 'roaming'), PI_CODING_AGENT_DIR: path.join(fixtureRoot, 'agent'), PI_CHATS_HOME: path.join(fixtureRoot, 'config'), PATH: '', FCC_PI_EXECUTABLE: 'fixture-fcc.exe' };
  const launcher = path.join(env.PI_CODING_AGENT_DIR, 'bin', 'pi-launcher.js');
  present.add(launcher);
  let forbiddenEffects = 0;
  const forbid = () => { forbiddenEffects++; throw new Error('Forbidden real effect in pure test'); };
  const module = { exports: {} };
  const attachmentModule = { exports: {} };
  const attachmentCode = (await transform(await readFile(path.join(root, 'mcp-server/src/attachmentInput.ts'), 'utf8'), { loader: 'ts', format: 'cjs' })).code;
  new vm.Script(attachmentCode).runInNewContext({ module: attachmentModule, exports: attachmentModule.exports, Buffer }, { timeout: 2000 });
  const image = { type: 'image', mimeType: 'image/png', data: (await readFile(path.join(root, 'scripts/fixtures/attachment.png'))).toString('base64') };
  const lifecycleModule = { exports: {} };
  const lifecycleCode = (await transform(await readFile(path.join(root, 'mcp-server/src/processLifecycle.ts'), 'utf8'), { loader: 'ts', format: 'cjs' })).code;
  new vm.Script(lifecycleCode).runInNewContext({ module: lifecycleModule, exports: lifecycleModule.exports, setTimeout, clearTimeout }, { timeout: 2000 });
  const modules = {
    './processLifecycle.js': lifecycleModule.exports,
    './attachmentInput.js': attachmentModule.exports,
    'node:child_process': { spawn: forbid },
    'node:http': { createServer: () => ({ on() { return this; }, listen: forbid, close: forbid }) },
    'node:crypto': { randomBytes: forbid },
    'node:fs': { existsSync: p => present.has(p), readFileSync: () => { throw new Error('No virtual config'); }, realpathSync: p => p, statSync: () => ({ isDirectory: () => true, isFile: () => true }), lstatSync: () => ({ isSymbolicLink: () => false }), mkdirSync() {}, appendFileSync() {}, writeFileSync: forbid, unlinkSync: forbid },
    'node:os': { homedir: () => fixtureRoot },
    'node:path': path,
    'node:url': { pathToFileURL: forbid },
  };
  const context = vm.createContext({ module, exports: module.exports, require(name) { assert(name in modules, 'No unapproved import: ' + name); return modules[name]; }, process: { env, argv: [], platform: 'win32', pid: 1234 }, Buffer, URL, console, setTimeout, clearTimeout, fetch: forbid });
  new vm.Script(code, { filename: 'agentBridge.pure-contract.cjs' }).runInContext(context, { timeout: 2000 });
  const { AgentBridge, piLaunchTarget } = module.exports;
  assert.equal(piLaunchTarget('auto').fcc, true, 'Legacy automatic FCC selection retained');
  assert.equal(piLaunchTarget('pi').fcc, false, 'Pi Normal ignores FCC executable override');
  assert.equal(piLaunchTarget('fcc').executable, 'fixture-fcc.exe');
  present.delete(launcher);
  assert.throws(() => piLaunchTarget('pi'), /not found/);
  present.add(launcher);
  env.FCC_PI_EXECUTABLE = '';
  assert.throws(() => piLaunchTarget('fcc'), /will not be substituted/);
  env.FCC_PI_EXECUTABLE = 'fixture-fcc.exe';
  checks.push('Explicit Pi/FCC launch modes never substitute each other; legacy auto behavior retained');
  const bridge = new AgentBridge('test-token');
  bridge.initStatus = 'ready'; bridge.activeRuntime = 'pi';
  const calls = [];
  bridge.rpc = async (command, fields) => { calls.push({ command, fields: structuredClone(fields) }); return { success: true, data: { ...bridge.piState, sessionFile: path.join(fixtureRoot, 'sessions', 'a.jsonl'), model: { id: 'model', provider: 'fixture', input: ['text', 'image'] } } }; };
  const request = async (command, fields) => {
    const req = Readable.from([Buffer.from(JSON.stringify({ command, fields }))]);
    Object.assign(req, { method: 'POST', url: '/api/v1/rpc', headers: { authorization: 'Bearer test-token' } });
    const response = { status: null, data: null, setHeader() {}, writeHead(n) { this.status = n; }, end(body) { this.data = JSON.parse(body); } };
    await bridge.handle(req, response); return response;
  };
  const exact = ' \t\n\nسلام ABC 123 — متن\n\n  پایان\n\t ';
  for (const runtime of ['pi', 'fcc']) {
    bridge.activeRuntime = runtime;
    for (const behavior of [undefined, 'followUp', 'steer']) {
      const fields = { message: exact, expectedRuntime: runtime, ...(behavior ? { streamingBehavior: behavior } : {}) };
      assert.equal((await request('prompt', fields)).status, 200);
      assert.equal(calls.at(-1).fields.message, exact);
      assert.equal(calls.at(-1).fields.streamingBehavior, behavior);
      assert(!('expectedRuntime' in calls.at(-1).fields));
    }
    const count = calls.length;
    assert.equal((await request('prompt', { message: exact, expectedRuntime: runtime === 'pi' ? 'fcc' : 'pi' })).status, 409);
    assert.equal(calls.length, count);
    for (const command of ['set_auto_compaction', 'set_auto_retry']) assert.equal((await request(command, { enabled: true, expectedRuntime: runtime })).status, 403);
    assert.equal(calls.length, count, 'Persistent setters never reach Pi');
    assert.equal((await request('prompt', { message: ' \n\t ', expectedRuntime: runtime })).status, 400);
  }
  checks.push('Exact Unicode/Persian/outer whitespace/blank lines survive Pi and FCC ordinary/follow-up/steer dispatch');
  checks.push('Runtime mismatch, blank text and protected-settings setters are refused before RPC dispatch');
  bridge.activeRuntime = 'pi';
  const bound = { message: exact, expectedRuntime: 'pi', images: [], attachmentSessionFile: path.join(fixtureRoot, 'sessions', 'a.jsonl'), attachmentExpectedModel: { id: 'model', provider: 'fixture' } };
  assert.equal((await request('prompt', bound)).status, 200);
  assert.equal(calls.at(-1).fields.message, exact);
  assert(!('attachmentExpectedModel' in calls.at(-1).fields));
  const originalRpc = bridge.rpc;
  bridge.rpc = async (...args) => { const response = await originalRpc(...args); if (args[0] === 'get_state') bridge.activeRuntime = 'fcc'; return response; };
  const before = calls.filter(c => c.command === 'prompt').length;
  assert.equal((await request('prompt', bound)).status, 409);
  assert.equal(calls.filter(c => c.command === 'prompt').length, before);
  checks.push('Attachment binding preserves text, strips internal metadata and refuses a runtime change during verification');
  bridge.activeRuntime = 'pi'; bridge.rpc = originalRpc;
  for (const message of ['', String.fromCharCode(32, 10, 9, 32)]) {
    assert.equal((await request('prompt', { ...bound, message, images: [image] })).status, 200);
    assert.equal(calls.at(-1).fields.message, message);
    const wire = JSON.parse(attachmentModule.exports.claudeImageInput(message, [image]));
    assert.equal(wire.message.content.filter(b => b.type === 'text').map(b => b.text).join(''), message);
    assert.equal(wire.message.content.filter(b => b.type === 'image').length, 1);
  }
  bridge.rpc = async (...args) => { const response = await originalRpc(...args); if (args[0] === 'get_state') bridge.pi = { exitCode: null }; return response; };
  assert.equal((await request('prompt', bound)).status, 409, 'Same-runtime child replacement during verification is refused');
  checks.push('Empty/whitespace-only image captions remain exact; real image validator/CLI serializer exercised; changed child refused before dispatch');
  bridge.rpc = originalRpc;
  bridge.activeRuntime = 'pi'; bridge.piState = {}; bridge.pi = { exitCode: null }; bridge.activeSessionFile = null; bridge.workspacePath = fixtureRoot;
  let stops = 0;
  bridge.stopPiForSwitch = async () => { stops++; bridge.pi = null; };
  bridge.initialize = async () => { bridge.pi = { exitCode: null }; bridge.activeRuntime = bridge.runtimeMode; bridge.workspacePath = bridge.requestedWorkspacePath; bridge.activeSessionFile = bridge.requestedSessionFile; bridge.piState = {}; bridge.initStatus = 'ready'; };
  assert.equal((await bridge.connectChat(null, fixtureRoot, false, 'pi')).reused, true);
  await bridge.connectChat(null, fixtureRoot, false, 'fcc'); assert.equal(stops, 1); assert.equal(bridge.activeRuntime, 'fcc');
  bridge.runtimeMode = 'auto';
  assert.equal((await bridge.connectChat(null, fixtureRoot, false, 'fcc')).reused, true); assert.equal(stops, 1); assert.equal(bridge.runtimeMode, 'fcc', 'Explicit runtime stays pinned through future recovery');
  bridge.piState.isStreaming = true;
  await assert.rejects(bridge.connectChat(null, fixtureRoot, false, 'pi'), /current Pi operation/); assert.equal(stops, 1);
  bridge.piState.isStreaming = false;
  present.delete(launcher);
  await assert.rejects(bridge.connectChat(null, fixtureRoot, false, 'pi'), /not found/); assert.equal(stops, 1);
  assert.equal(forbiddenEffects, 0);
  checks.push('Mode switches replace the sole child, same-mode reuse works, busy/missing-runtime refusal preserves the current child (all lifecycle effects mocked)');
  const native = await readFile(path.join(root, 'src-tauri/src/chat_attachments.rs'), 'utf8');
  assert(native.includes('expected_runtime:Option<String>'));
  assert(native.includes('"expectedRuntime":expected_pi_runtime'));
  assert(native.includes('let mut prompt=message.clone();'));
  const desktopNative = await readFile(path.join(root, 'src-tauri/src/desktop_pi_bridge.rs'), 'utf8');
  assert(desktopNative.includes('body.trim().is_empty() && attachments.is_empty()'));
  assert(!(await readFile(path.join(root, 'src/components/ClaudeDesktopChats.tsx'), 'utf8')).includes('Please inspect the attached content.'));
  checks.push('Static native/Desktop checks retain original attachment-only text (not native execution evidence)');
  result.passed = true;
} catch (error) { result.error = String(error); result.stack = error.stack; }
await writeFile(path.join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(result, null, 2));
if (!result.passed) process.exitCode = 1;
