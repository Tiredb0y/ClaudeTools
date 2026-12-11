// Real composer/hook, synthetic browser IPC. NEVER native/provider/model acceptance.
import { chromium } from '../.build/pi-chats-ui-redesign/test-tools/node_modules/playwright-core/index.mjs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url), { build } = require('../mcp-server/node_modules/esbuild');
const root = path.resolve(import.meta.dirname, '..');
const label = process.argv[2]; if (!/^[a-z0-9_-]+$/i.test(label || '')) throw new Error('Unique output label required');
const out = path.join(root, '.build/pi-chats-ui-redesign', label); await mkdir(out);
const result = { status: 'FAIL', syntheticBrowserFixture: true, nativeEvidence: false, modelEvidence: false, checks: [] };
const stub = path.join(root, 'scripts/fixtures/attachment-native-browser.ts');
await build({ entryPoints: [path.join(root, 'scripts/fixtures/chat-attachments-browser.tsx')], outfile: path.join(out, 'fixture.js'), bundle: true, format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, alias: { '@tauri-apps/api/core': stub, '@tauri-apps/api/webview': stub, '@tauri-apps/plugin-dialog': stub } });
await writeFile(path.join(out, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="fixture.css"><style>*{box-sizing:border-box}body{margin:0;font:14px Arial}nav{display:flex;gap:8px;flex-wrap:wrap}section{padding:12px}button,select{font:inherit}h1{font-size:18px}</style></head><body><div id="root"></div><script type="module" src="fixture.js"></script></body></html>');
let browser;
const server = createServer(async (req, res) => { const name = req.url === '/' ? 'index.html' : req.url.slice(1); if (!['index.html','fixture.js','fixture.css'].includes(name)) { res.writeHead(404).end(); return; } res.setHeader('Content-Type',name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html'); res.end(await readFile(path.join(out,name))); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
try {
  browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' });
  const pageErrors = []; page.on('pageerror', e => pageErrors.push(String(e)));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('button', { name: 'Attach files', exact: true }).waitFor();
  const count = n => page.waitForFunction(n => document.querySelectorAll('[aria-label="Attached files"] > li').length === n, n);
  const drop = async files => page.evaluate(files => {
    const data = new DataTransfer(); for (const file of files) data.items.add(new File([new Uint8Array(file.bytes)], file.name, { type: file.mime || 'text/plain' }));
    document.querySelector('footer').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  }, files);
  const textFile = (name, text) => ({ name, bytes: [...new TextEncoder().encode(text)] });
  await drop([textFile('سلام.txt', 'exact\n\nسلام')]); await count(1);
  assert.equal(await page.getByRole('button', {name:'Send',exact:true}).isEnabled(), true);
  await page.locator('.chat-attachment-name').click(); await page.getByRole('dialog').waitFor();
  assert.equal(await page.locator('dialog pre').textContent(), 'exact\n\nسلام');
  await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({state:'hidden'});
  await drop([textFile('duplicate.txt','exact\n\nسلام')]); await page.waitForFunction(() => !window.attachmentFixture.controller.busy); await count(1);
  await page.getByRole('button',{name:'Remove سلام.txt',exact:true}).click(); await count(0);
  result.checks.push('DOM file drop, attachment-only send, exact Unicode/blank-line preview, modal Escape, scoped dedup and removal');
  const before = await page.evaluate(() => window.attachmentFixture.calls.length);
  await drop(Array.from({length:5},(_,i)=>textFile(`${i}.txt`,String(i))));
  await page.getByRole('alert').filter({hasText:'Select at most 4 files'}).waitFor(); await count(0);
  assert.equal(await page.evaluate(before => window.attachmentFixture.calls.slice(before).filter(c=>c.action==='import').length,before),0);
  await drop([textFile('bad.exe','MZ')]); await page.getByRole('alert').filter({hasText:'Unsupported format'}).waitFor();
  result.checks.push('Five-file selection refused before import; import error visible');
  await page.evaluate(() => { window.attachmentFixture.paths = ['C:/fixture/picker.txt']; });
  await page.getByRole('button',{name:'Attach files',exact:true}).click(); await count(1);
  assert.equal(await page.evaluate(()=>window.attachmentFixture.calls.find(c=>c.command==='plugin:dialog|open').options.multiple),true);
  await page.getByRole('button',{name:'Remove picker.txt',exact:true}).click(); await count(0);
  const image = [...await readFile(path.join(root,'scripts/fixtures/attachment.png'))];
  await page.evaluate(bytes => { const data = new DataTransfer(); data.items.add(new File([new Uint8Array(bytes)],'clipboard.png',{type:'image/png'})); document.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data})); },image);
  await count(1); await page.locator('.chat-attachment-name').click(); await page.getByRole('dialog').waitFor(); assert.equal(await page.locator('dialog img').evaluate(img=>img.complete && img.naturalWidth),24); await page.getByRole('button',{name:'Close attachment preview',exact:true}).click();
  await page.getByRole('button',{name:'Remove clipboard.png',exact:true}).click(); await count(0);
  result.checks.push('Mock multi-file picker IPC options and synthetic clipboard image use shared hook; real PNG preview decodes to 24px');
  for (const control of ['Toggle disabled','Toggle streaming']) {
    await page.getByRole('button',{name:control,exact:true}).click();
    const n = await page.evaluate(()=>window.attachmentFixture.calls.filter(c=>c.action==='import').length);
    await drop([textFile('blocked.txt',control)]);
    assert.equal(await page.evaluate(()=>window.attachmentFixture.calls.filter(c=>c.action==='import').length),n);
    assert.equal(await page.getByRole('button',{name:'Attach files',exact:true}).isDisabled(),true);
    await page.getByRole('button',{name:control,exact:true}).click();
  }
  result.checks.push('Disabled and streaming composer prevent DOM file import and disable picker');
  await page.waitForFunction(()=>typeof window.attachmentFixture.drop==='function');
  // Keep the callback itself inside the browser so it can be invoked after teardown.
  await page.evaluate(()=>{window.staleFixtureDrop=window.attachmentFixture.drop;});
  await page.getByRole('button',{name:'Toggle disabled',exact:true}).click();
  const pathsBefore = await page.evaluate(()=>window.attachmentFixture.calls.filter(c=>c.action==='import_path').length);
  await page.evaluate(()=>window.staleFixtureDrop({payload:{type:'drop',paths:['C:/fixture/blocked-native.txt']}}));
  assert.equal(await page.evaluate(()=>window.attachmentFixture.calls.filter(c=>c.action==='import_path').length),pathsBefore);
  await page.getByRole('button',{name:'Toggle disabled',exact:true}).click();
  await page.waitForFunction(()=>typeof window.attachmentFixture.drop==='function');
  await page.evaluate(()=>window.attachmentFixture.drop({payload:{type:'drop',paths:['C:/fixture/native-callback.txt']}})); await count(1);
  await page.getByRole('button',{name:'Remove native-callback.txt',exact:true}).click(); await count(0);
  // Deterministically pause File.arrayBuffer, not the backend import request.
  await page.evaluate(()=>{
    window.fixtureReadRelease=undefined;
    const file=new File(['delayed bytes'],'late-read.txt',{type:'text/plain'});
    file.arrayBuffer=()=>new Promise(resolve=>{window.fixtureReadRelease=()=>resolve(new TextEncoder().encode('delayed bytes').buffer);});
    void window.attachmentFixture.controller.importFiles([file]);
  });
  await page.waitForFunction(()=>typeof window.fixtureReadRelease==='function');
  await page.getByRole('button',{name:'Switch conversation',exact:true}).click();
  await page.evaluate(()=>window.fixtureReadRelease());
  await page.waitForFunction(()=>!window.attachmentFixture.controller.busy); await count(0);
  assert.equal(await page.evaluate(()=>window.attachmentFixture.entries.some(e=>e.originalFilename==='late-read.txt')),false);
  await page.getByRole('button',{name:'Switch conversation',exact:true}).click();
  result.checks.push('Mock native callback imports while active, saved disabled callback refuses; scope switch during File.arrayBuffer prevents any backend import');
  await page.evaluate(()=>{window.attachmentFixture.delay=true;});
  await drop([textFile('old-a.txt','first'),textFile('must-not-import.txt','second')]);
  await page.getByText('Processing attachments…',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Switch conversation',exact:true}).click();
  await page.evaluate(()=>window.attachmentFixture.release());
  await page.waitForFunction(()=>!window.attachmentFixture.controller.busy); await count(0);
  assert.equal(await page.evaluate(()=>window.attachmentFixture.entries.some(e=>e.originalFilename==='must-not-import.txt')),false);
  await page.getByRole('button',{name:'Switch conversation',exact:true}).click(); await count(1);
  await page.getByRole('button',{name:'Retain uncertain',exact:true}).click(); await count(0);
  await page.getByText('Retained message attachments (1)',{exact:true}).click();
  await page.getByText('An earlier submission has an uncertain outcome. Content is retained; no automatic replay is performed.',{exact:true}).waitFor();
  result.checks.push('Conversation switch stops queued import jobs, no cross-conversation display; attempted Pi attachments retained in history without automatic replay');
  for (const runtime of ['pi','claude-code','desktop']) {
    await page.getByLabel('Runtime',{exact:true}).selectOption(runtime); await count(0);
    await drop([textFile(`${runtime}.txt`,`${runtime}\n\nسلام`)]); await count(1);
    for (const width of [1000,1024,1280]) {
      await page.setViewportSize({width,height:700});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      const box = await page.locator('footer').boundingBox(); assert(box.y>=0 && box.y+box.height<=701);
      await page.screenshot({path:path.join(out,`${runtime}-${width}.png`)});
    }
    await page.getByRole('button',{name:`Remove ${runtime}.txt`,exact:true}).click(); await count(0);
  }
  result.checks.push('Runtime isolation and compact visible composer at 1000/1024/1280 x 700 (browser only)');
  assert.deepEqual(pageErrors,[]); result.status='PASS';
} catch(e) {result.error=String(e);result.stack=e.stack;} finally { if(browser)await browser.close(); await new Promise(r=>server.close(r)); await writeFile(path.join(out,'result.json'),JSON.stringify(result,null,2),{flag:'wx'}); console.log(JSON.stringify(result,null,2)); }
if(result.status!=='PASS')process.exitCode=1;
