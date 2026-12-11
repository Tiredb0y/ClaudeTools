// Exercise the actual TSX handlers in a VM with ALL dialogs/IPC/state mocked.
// This test never imports the application or starts native maintenance/processes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The source snapshot must retain the existing main-window capability manifest.
// Dialog mocks alone cannot prove that packaged IPC is allowed by Tauri's ACL.
const capability = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/capabilities/default.json'), 'utf8'));
assert.deepEqual(capability.windows, ['main']);
assert.deepEqual(capability.permissions, ['core:default', 'opener:default', 'dialog:default']);
const cases = [
  ['Accounts', 'handleDeleteAccount', ['fixture-account'], 'delete_account'],
  ['Projects', 'handleDeleteProject', ['fixture-project'], 'delete_project'],
  ['Agents', 'handleAbortSession', ['fixture-session'], 'abort_pi_session'],
  ['PiChats', 'remove', [], 'pi_chats_delete_conversation'],
  ['Settings', 'startMaintenance', ['uninstall'], 'pi_maintenance_start'],
];
function extract(component, name) {
  const text = fs.readFileSync(path.join(root, 'src/components', component + '.tsx'), 'utf8');
  const source = ts.createSourceFile(component + '.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let handler, imported = false, awaitedDialogs = 0;
  function visit(node) {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier.text === '@tauri-apps/plugin-dialog') {
      imported ||= node.importClause?.namedBindings?.elements?.some(e => e.propertyName?.text === 'confirm' && e.name.text === 'confirmDialog') ?? false;
    }
    if (ts.isCallExpression(node)) {
      assert(!(ts.isIdentifier(node.expression) && node.expression.text === 'confirm'), component + ': unsafe global confirm');
      assert(!(ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText(source) === 'window' && node.expression.name.text === 'confirm'), component + ': unsafe window.confirm');
      if (ts.isIdentifier(node.expression) && node.expression.text === 'confirmDialog') {
        assert(ts.isAwaitExpression(node.parent), component + ': dialog result not awaited');
        awaitedDialogs++;
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) handler = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert(imported && awaitedDialogs === 1 && handler && ts.isArrowFunction(handler), component + ': expected explicit asynchronous confirmation handler');
  const result = ts.transpileModule('const tested = ' + handler.getText(source) + '; tested;', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }, reportDiagnostics: true,
  });
  assert(!(result.diagnostics ?? []).some(d => d.category === ts.DiagnosticCategory.Error));
  return result.outputText;
}
function fixture(code, invokeFailure = false) {
  let answer, rejectAnswer;
  const pending = new Promise((resolve, reject) => { answer = resolve; rejectAnswer = reject; });
  const ipc = [], dialogs = [], effects = [];
  const state = {
    selected: { summary: { title: 'Fixture conversation', file: 'fixture.jsonl' } }, connectedFile: 'other.jsonl',
    samePath: (a, b) => a === b, maintenanceJobRef: { current: '' }, maintenanceStartingRef: { current: false }, maintenanceStatusEpoch: { current: 0 }, maintenanceReady: true, updateScope: 'fixture-scope', directNetwork: false,
    crypto: { randomUUID: () => 'fixture-job' },
    confirmDialog: (...args) => { dialogs.push(args); return pending; },
    invoke: async (command, args) => { ipc.push({ command, args }); if (invokeFailure) throw Error('Fixture IPC failure'); return command === 'pi_maintenance_start' ? 'fixture-job' : undefined; },
    console: { error: (...args) => effects.push(['consoleError', ...args]) }, alert: value => effects.push(['alert', value]),
    loadAccounts: async () => {}, loadProjects: async () => {}, loadData: async () => {}, refresh: async () => {},
  };
  for (const name of ['setBusy', 'setError', 'setSelected', 'setMaintenanceError', 'setMaintenanceStatusError', 'setMaintenanceLog', 'setMaintenanceResult', 'setMaintenanceJob', 'setMaintenanceOperation']) state[name] = value => effects.push([name, value]);
  const handler = vm.runInNewContext(code, state, { timeout: 1000 });
  return { state, ipc, dialogs, effects, handler, answer, rejectAnswer };
}
let tested = 0;
for (const [component, name, args, expected] of cases) {
  const code = extract(component, name);
  for (const outcome of ['cancel', 'accept', 'dialogFailure', 'ipcFailure']) {
    const f = fixture(code, outcome === 'ipcFailure');
    const task = f.handler(...args);
    await Promise.resolve();
    assert.equal(f.dialogs.length, 1, component + ': confirmation not requested');
    assert.equal(f.ipc.length, 0, component + ': IPC ran before confirmation resolved');
    assert.equal(f.state.maintenanceJobRef.current, '', component + ': maintenance job created before consent');
    assert.equal(f.dialogs[0][1].cancelLabel, 'Cancel');
    assert.equal(f.dialogs[0][1].kind, 'warning');
    if (outcome === 'dialogFailure') f.rejectAnswer(Error('Fixture dialog failure')); else f.answer(outcome !== 'cancel');
    await task;
    const allowed = outcome === 'accept' || outcome === 'ipcFailure';
    assert.equal(f.ipc.length, allowed ? 1 : 0, component + ': incorrect consent gating');
    if (allowed) assert.equal(f.ipc[0].command, expected);
    if (outcome.endsWith('Failure')) assert(f.effects.some(([key]) => ['alert', 'setError', 'setMaintenanceError'].includes(key)), component + ': failure was not surfaced');
    if (component === 'PiChats') assert.deepEqual(f.effects.filter(([key]) => key === 'setBusy').map(([, value]) => value), [true, false]);
    if (component === 'Settings' && outcome !== 'accept') assert.equal(f.state.maintenanceJobRef.current, '');
    tested++;
  }
  if (component === 'PiChats') {
    for (const active of [false, true]) {
      const f = fixture(code);
      if (active) f.state.connectedFile = 'fixture.jsonl'; else f.state.selected = null;
      await f.handler();
      assert.equal(f.dialogs.length, 0);assert.equal(f.ipc.length, 0);
      tested++;
    }
  }
  if (component === 'Settings') {
    const f = fixture(code);f.state.maintenanceJobRef.current = 'existing-job';await f.handler('uninstall');
    assert.equal(f.dialogs.length, 0);assert.equal(f.ipc.length, 0);assert.equal(f.state.maintenanceJobRef.current, 'existing-job');tested++;
  }
}
console.log(JSON.stringify({ status: 'PASS', handlers: cases.length, cases: tested + 1, handlerCases: tested, capabilityCases: 1, confirmationCapabilityConfigured: true, pendingCancelRejectPreventEffects: true, mutatingCallsMocked: true, hostMaintenanceExecuted: false }, null, 2));
