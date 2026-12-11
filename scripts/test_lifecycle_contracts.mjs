// Real candidate logic, virtual clocks and in-memory process/network/filesystem doubles only.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { transform } from '../mcp-server/node_modules/esbuild/lib/main.js';
const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, '.build/lifecycle-contracts', process.argv[2] || 'attempt-1');
await mkdir(out, { recursive: true });
const result = { status: 'FAIL', realProductRuntimeLaunched: false, realProcessTreeEvidence: false, actualDesktop: false, modelEvidence: false, checks: [] };
const flush = async () => { for (let n = 0; n < 20; n++) await Promise.resolve(); };
function clock() {
  let now = 0, id = 0; const tasks = new Map();
  return { now: () => now, tasks,
    setTimeout(fn, ms = 0) { const key = ++id; tasks.set(key, { at: now + ms, fn }); return key; },
    clearTimeout(key) { tasks.delete(key); },
    async advance(ms) {
      const end = now + ms; await flush();
      while (true) {
        const next = [...tasks].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at; tasks.delete(next[0]); next[1].fn(); await flush();
      }
      now = end; await flush();
    },
    async settle(promise, budget = 50000) {
      let done = false, error, value;
      promise.then(v => { done = true; value = v; }, e => { done = true; error = e; });
      for (let i = 0; !done && i < 200; i++) {
        await flush(); if (done) break;
        const next = [...tasks.values()].sort((a, b) => a.at - b.at)[0];
        assert(next, 'Pending promise has no virtual progress');
        assert(next.at <= budget, 'Virtual deadline exceeded');
        await this.advance(Math.max(0, next.at - now));
      }
      assert(done, 'Promise did not settle'); if (error) throw error; return value;
    }
  };
}
function child({ eof = false, kill = true } = {}) {
  const c = new EventEmitter(); Object.assign(c, { pid: 42, exitCode: null, signalCode: null, kills: 0, eofCount: 0 });
  c.exit = (code = 0, signal = null) => { c.exitCode = code; c.signalCode = signal; c.emit('exit', code, signal); };
  c.stdin = { end() { c.eofCount++; if (eof) c.exit(); } };
  c.kill = () => { c.kills++; if (kill === 'throw') throw Error('mock kill error'); if (kill) c.exit(null, 'SIGTERM'); return !!kill; };
  return c;
}
const lifecycleSource = await readFile(path.join(root, 'mcp-server/src/processLifecycle.ts'), 'utf8');
const lifecycleCode = (await transform(lifecycleSource, { loader: 'ts', format: 'cjs' })).code;
const bridgeSource = await readFile(path.join(root, 'mcp-server/src/agentBridge.ts'), 'utf8');
const bridgeCode = (await transform(bridgeSource + '\nexport { AgentBridge, startBridge };', { loader: 'ts', format: 'cjs' })).code;
function lifecycle(c) {
  const module = { exports: {} };
  new vm.Script(lifecycleCode).runInNewContext({ module, exports: module.exports, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
  return module.exports;
}
function fixture() {
  const c = clock(), servers = [], spawns = [], writes = [], exits = [], events = new EventEmitter();
  let health = false, randomCalls = 0, spawnImpl = () => child();
  const env = { LOCALAPPDATA: path.resolve('VIRTUAL/local'), USERPROFILE: path.resolve('VIRTUAL'), APPDATA: path.resolve('VIRTUAL/roaming'), FCC_PI_EXECUTABLE: 'virtual-fcc-pi.exe', CLOUDTOOLS_BRIDGE_OWNER_ID: 'owned-fixture-id' };
  const modules = {
    './processLifecycle.js': lifecycle(c), './attachmentInput.js': { validateImages() { return []; } },
    'node:child_process': { spawn(...args) { spawns.push(args); return spawnImpl(...args); } },
    'node:http': { createServer() { const s = new EventEmitter(); s.closeCalls = 0; s.forceCalls = 0; s.holdClose = false; s.listen = (...a) => a.at(-1)(); s.close = callback => { s.closeCalls++; s.callback = callback; if (!s.holdClose) callback(); }; s.closeAllConnections = () => { s.forceCalls++; s.callback?.(); }; servers.push(s); return s; } },
    'node:crypto': { randomBytes() { return { toString() { return String(++randomCalls).padStart(64, '0'); } }; } },
    'node:fs': { existsSync: () => true, readFileSync() { throw Error('No virtual config/state'); }, realpathSync: p => p, statSync: () => ({ isDirectory: () => true, isFile: () => true }), lstatSync: () => ({ isSymbolicLink: () => false }), mkdirSync() {}, appendFileSync() {}, writeFileSync(...args) { writes.push(args); }, unlinkSync() {} },
    'node:path': path, 'node:os': { homedir: () => env.USERPROFILE }, 'node:url': { pathToFileURL() { throw Error('Unapproved entrypoint'); } }
  };
  const module = { exports: {} }, stdin = new EventEmitter(); stdin.resume = () => {};
  const context = { module, exports: module.exports, require(name) { assert(name in modules, name); return modules[name]; }, process: { env, argv: [], pid: 1234, platform: 'win32', cwd: () => env.USERPROFILE, on: events.on.bind(events), once: events.once.bind(events), stdin, exit(code) { exits.push(code); } }, Buffer, URL, AbortSignal, console, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, Date: class extends Date { static now() { return c.now(); } }, fetch: async () => ({ ok: health }) };
  new vm.Script(bridgeCode).runInNewContext(context);
  return { c, ...module.exports, servers, spawns, writes, exits, events, health(value) { health = value; }, spawn(fn) { spawnImpl = fn; }, randomCalls: () => randomCalls };
}
const check = async (name, fn) => { await fn(); result.checks.push({ name, status: 'PASS' }); };
try {
  await check('Already-exited and signal-terminated children receive no EOF or kill', async () => {
    for (const signal of [false, true]) { const c = clock(), p = child(); p.exitCode = signal ? null : 0; p.signalCode = signal ? 'SIGTERM' : null; await lifecycle(c).stopOwnedChild(p, 8000, 3000); assert.equal(p.kills, 0); assert.equal(p.eofCount, 0); assert.equal(c.tasks.size, 0); }
  });
  await check('EOF success cancels timers and removes the exit listener', async () => {
    const c = clock(), p = child({ eof: true }); await lifecycle(c).stopOwnedChild(p, 8000, 3000); assert.equal(p.kills, 0); assert.equal(p.listenerCount('exit'), 0); assert.equal(c.tasks.size, 0);
  });
  await check('Stalled EOF gets 8 seconds before one retained-child kill; synchronous signal exit settles', async () => {
    const c = clock(), p = child(); let done = false; const stop = lifecycle(c).stopOwnedChild(p, 8000, 3000).then(() => { done = true; }); await c.advance(7999); assert.equal(p.kills, 0); assert(!done); await c.advance(1); await stop; assert.equal(p.kills, 1); assert.equal(c.tasks.size, 0); assert.equal(p.listenerCount('exit'), 0);
  });
  await check('Termination without exit rejects at 11 seconds and clears listeners, rather than reporting success', async () => {
    const c = clock(), p = child({ kill: false }); const stop = lifecycle(c).stopOwnedChild(p, 8000, 3000); const rejection = assert.rejects(stop, /did not exit/); await c.advance(10999); assert.equal(p.kills, 1); await c.advance(1); await rejection; assert.equal(c.tasks.size, 0); assert.equal(p.listenerCount('exit'), 0);
  });
  await check('Kill errors reject, clean timers and preserve uncertainty', async () => {
    const c = clock(), p = child({ kill: 'throw' }); const rejection = assert.rejects(lifecycle(c).stopOwnedChild(p, 2, 2), /Could not stop/); await c.advance(2); await rejection; assert.equal(c.tasks.size, 0);
  });
  await check('An external healthy FCC service is not spawned, retained or stopped', async () => {
    const f = fixture(); f.health(true); const b = new f.AgentBridge('token'); b.runtimeMode = 'fcc'; b.pi = child({ eof: true }); await b.initialize(); assert.equal(b.fccOwnership, 'external'); assert.equal(b.ownedFcc, null); assert.equal(f.spawns.length, 0); await b.close(); assert.equal(f.spawns.length, 0);
  });
  await check('App-started FCC is retained without detached/unref and closed exactly once', async () => {
    const f = fixture(), service = child(); f.spawn(() => { f.health(true); return service; }); const b = new f.AgentBridge('token'); b.runtimeMode = 'fcc'; b.pi = child({ eof: true }); await f.c.settle(b.initialize()); assert.equal(f.spawns.length, 1); assert(!f.spawns[0][2].detached); assert.equal(b.ownedFcc, service); assert.equal(b.fccOwnership, 'owned'); const a = b.close(), d = b.close(); await f.c.settle(Promise.all([a, d])); assert.equal(service.kills, 1); assert.equal(service.eofCount, 1); assert.equal(f.servers[0].closeCalls, 1);
  });
  await check('Unhealthy still-running owned FCC refuses a duplicate launch', async () => {
    const f = fixture(), service = child(); const b = new f.AgentBridge('token'); b.runtimeMode = 'fcc'; b.pi = child(); b.ownedFcc = service; const rejection = assert.rejects(b.initialize(), /duplicate/); await f.c.settle(rejection); assert.equal(f.spawns.length, 0); assert.equal(b.ownedFcc, service);
  });
  await check('Shutdown during FCC readiness prevents spawning a service or Pi', async () => {
    const f = fixture(), b = new f.AgentBridge('token'); b.runtimeMode = 'fcc'; const rejection = assert.rejects(b.initialize(), /shutting down/); await flush(); b.shuttingDown = true; await f.c.settle(rejection); assert.equal(f.spawns.length, 0);
  });
  await check('Pi timeout still closes owned FCC and drains HTTP; shutdown rejects on uncertainty', async () => {
    const f = fixture(), b = new f.AgentBridge('token'); b.pi = child({ kill: false }); const service = child({ eof: true }); b.ownedFcc = service; const rejection = assert.rejects(b.close(), /did not exit/); await f.c.settle(rejection); assert.equal(service.eofCount, 1); assert.equal(f.servers[0].closeCalls, 1);
  });
  await check('HTTP drain has a 2-second forced-connection-close deadline', async () => {
    const f = fixture(), b = new f.AgentBridge('token'); f.servers[0].holdClose = true; const p = b.close(); await f.c.advance(1999); assert.equal(f.servers[0].forceCalls, 0); await f.c.advance(1); await p; assert.equal(f.servers[0].forceCalls, 1);
  });
  await check('Shutdown marks closing before response finish and refuses concurrent prompt dispatch', async () => {
    const f = fixture(), b = new f.AgentBridge('token'); let calls = 0; b.rpc = async () => { calls++; return {}; };
    const send = async (url, payload) => { const req = Readable.from([Buffer.from(JSON.stringify(payload))]); Object.assign(req, { method: 'POST', url, headers: { authorization: 'Bearer token' } }); const res = new EventEmitter(); Object.assign(res, { status: 0, setHeader() {}, writeHead(status) { this.status = status; }, end() {} }); await b.handle(req, res); return res; };
    const shutdown = await send('/api/v1/shutdown', {}); assert.equal(shutdown.status, 202); assert(b.shuttingDown); const prompt = await send('/api/v1/rpc', { command: 'prompt', fields: { message: 'original', expectedRuntime: 'pi' } }); assert.equal(prompt.status, 503); assert.equal(calls, 0); shutdown.emit('finish'); await flush(); assert.deepEqual(f.exits, [0]);
  });
  await check('Disconnected shutdown response still closes once; health reports stopping', async () => {
    const f = fixture(), b = new f.AgentBridge('token');
    const req = new Readable({ read() { this.push(null); } }); Object.assign(req, { method: 'POST', url: '/api/v1/shutdown', headers: { authorization: 'Bearer token' } });
    const res = new EventEmitter(); Object.assign(res, { setHeader() {}, writeHead() {}, end() {} });
    await b.handle(req, res); res.emit('close'); res.emit('finish'); await flush(); assert.deepEqual(f.exits, [0]); assert.equal(f.servers[0].closeCalls, 1);
    const healthReq = { method: 'GET', url: '/health', headers: {} }, healthRes = { setHeader() {}, writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
    await b.handle(healthReq, healthRes); assert.equal(healthRes.status, 503); assert.equal(healthRes.body.bridgeStatus, 'stopping');
  });
  await check('Shutdown failure returns a nonzero process status after cleanup', async () => {
    const f = fixture(), b = new f.AgentBridge('token'); b.pi = child({ kill: false });
    const req = { method: 'POST', url: '/api/v1/shutdown', headers: { authorization: 'Bearer token' } }, res = new EventEmitter(); Object.assign(res, { setHeader() {}, writeHead() {}, end() {} });
    await b.handle(req, res); res.emit('finish'); await f.c.advance(11000); assert.deepEqual(f.exits, [1]); assert.equal(f.servers[0].closeCalls, 1);
  });
  await check('Unexpected Pi exit rejects pending work, schedules recovery and does not replay the prompt', async () => {
    const f = fixture(), b = new f.AgentBridge('token'), p = child(); b.pi = p; let rejected, recoveries = 0; b.pending.set('original-id', { timer: f.c.setTimeout(() => {}, 5000), reject(error) { rejected = error; } }); b.scheduleRecovery = async () => { recoveries++; }; b.handlePiExit(p, 1, null); assert.match(String(rejected), /not replayed/); assert.equal(b.pending.size, 0); assert.equal(recoveries, 1); assert.equal(f.spawns.length, 0);
  });
  await check('Intentional stop and app shutdown suppress Pi automatic recovery', async () => {
    for (const mode of ['stoppingPi', 'shuttingDown']) { const f = fixture(), b = new f.AgentBridge('token'), p = child(); b.pi = p; b[mode] = mode === 'stoppingPi' ? p : true; b.scheduleRecovery = () => { throw Error('Recovery forbidden'); }; b.handlePiExit(p, 0, null); assert.equal(b.pi, null); }
  });
  await check('Each bridge launch generates a fresh token and writes its native owner binding', async () => {
    const f = fixture(); f.AgentBridge.prototype.initialize = async () => {}; await f.startBridge(); await f.startBridge(); assert.equal(f.randomCalls(), 2); const states = f.writes.map(a => JSON.parse(a[1])); assert.equal(states.length, 2); assert.notEqual(states[0].token, states[1].token); assert.equal(states[0].ownerId, 'owned-fixture-id');
  });
  await check('Independent Claude termination handles exit, signal exit, retained-child kill and uncertain failure', async () => {
    const source = await readFile(path.join(root, 'mcp-server/src/claudeCodeHost.ts'), 'utf8');
    const code = (await transform(source, { loader: 'ts', format: 'cjs' })).code;
    const module = { exports: {} };
    new vm.Script(code).runInNewContext({ module, exports: module.exports, require() { return {}; }, process: { argv: [] } });
    for (const exited of ['code','signal']) { const p = child(); p.exitCode = exited === 'code' ? 0 : null; p.signalCode = exited === 'signal' ? 'SIGTERM' : null; await module.exports.terminate(p); assert.equal(p.kills, 0); }
    const running = child(); await module.exports.terminate(running); assert.equal(running.kills, 1);
    await assert.rejects(module.exports.terminate(child({ kill: false })), /outcome remains uncertain/);
  });
  await check('Terminal sends original Persian/Unicode, tabs and boundary whitespace without trimming the prompt', async () => {
    const source = await readFile(path.join(root, 'mcp-server/src/terminal.ts'), 'utf8');
    const code = (await transform(source, { loader: 'ts', format: 'cjs' })).code;
    const rl = new EventEmitter(), calls = []; rl.prompt = () => {}; rl.close = () => {};
    const modules = { 'node:readline': { createInterface: () => rl }, 'node:fs': { readFileSync: () => JSON.stringify({ port: 43127, token: 'virtual', pid: 42 }) }, 'node:path': path, 'node:os': { homedir: () => 'virtual' } };
    const module = { exports: {} };
    new vm.Script(code).runInNewContext({ module, exports: module.exports, require(name) { assert(name in modules); return modules[name]; }, process: { env: {}, cwd: () => 'virtual', stdin: {}, stdout: {}, exit() { throw Error('Unexpected exit'); } }, console: { log() {}, error() {} }, AbortSignal, AbortController: class { signal = { aborted: true }; abort() {} }, fetch: async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => ({ status: 'ready' }) }; } });
    await flush(); assert.equal(rl.listenerCount('line'), 1);
    const exact = ' \t\n\nسلام ABC — متن\n\n پایان\t ';
    await rl.listeners('line')[0](exact);
    assert.equal(JSON.parse(calls.at(-1).options.body).message, exact); assert(calls.at(-1).url.endsWith('/api/v1/terminal/prompt'));
  });
  result.status = 'PASS';
} catch (error) { result.error = String(error); result.stack = error.stack; }
await writeFile(path.join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(result, null, 2));
if (result.status !== 'PASS') process.exitCode = 1;
