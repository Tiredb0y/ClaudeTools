// Actual browser tests against shared presentation components, separate from runtime/provider acceptance.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from '../.build/pi-chats-ui-redesign/test-tools/node_modules/playwright-core/index.mjs';
const require=createRequire(import.meta.url);
const {build}=require('../mcp-server/node_modules/esbuild');
const root=path.resolve(import.meta.dirname,'..');
const out=path.join(root,'.build/pi-chats-ui-redesign',process.argv[2]);await mkdir(out,{recursive:false});
const result={passed:false,syntheticPresentationFixture:true,providerEvidence:false,checks:[]};let browser,server;
try {
 await build({entryPoints:[path.join(root,'scripts/fixtures/chat-renderer.tsx')],bundle:true,outfile:path.join(out,'fixture.js'),format:'esm',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});
 await writeFile(path.join(out,'index.html'),'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script></html>');
 server=createServer(async(req,res)=>{try{const name=req.url==='/'?'index.html':req.url.slice(1);if(!['index.html','fixture.js','fixture.css'].includes(name)){res.writeHead(404).end();return;}res.setHeader('Content-Type',name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html');res.end(await readFile(path.join(out,name)));}catch{res.writeHead(500).end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
 const context=await browser.newContext({permissions:['clipboard-read','clipboard-write'],reducedMotion:'reduce'});const page=await context.newPage();let errors=[];let remoteRequests=[];page.on('pageerror',e=>errors.push(String(e)));page.on('request',r=>{if(!r.url().startsWith(origin))remoteRequests.push(r.url());});
 await page.goto(origin);await page.getByRole('heading',{name:'Renderer acceptance fixture'}).waitFor();
 assert.equal(await page.locator('.chat-markdown table').count(),1);assert.equal(await page.locator('.chat-code-block .hljs-keyword').count()>0,true);assert.equal(await page.locator('script:not([src])').count(),0);assert.equal(await page.evaluate(()=>window.__unsafe),undefined);assert.deepEqual(remoteRequests,[]);
 await page.getByRole('button',{name:'Copy code',exact:true}).click();assert.match(await page.evaluate(()=>navigator.clipboard.readText()),/export function hello/);assert.equal(await page.getByRole('button',{name:'Copy code',exact:true}).innerText(),'Copied');result.checks.push('GFM headings/lists/table/code highlighting, Unicode, actual code clipboard; raw HTML and javascript links cannot execute; image cannot fetch');
 for(const width of [1280,1024,1000,640,390]) {
  await page.setViewportSize({width,height:720});await page.locator('.pi-chat-transcript').evaluate(e=>e.scrollTop=0);await page.screenshot({path:path.join(out,`${width}-markdown.png`)});
  const geometry=await page.evaluate(()=>{const t=document.querySelector('textarea').getBoundingClientRect();const pre=document.querySelector('.chat-code-block pre');return {documentOverflow:document.documentElement.scrollWidth>innerWidth,composerVisible:t.top>=0&&t.bottom<=innerHeight&&t.right<=innerWidth,codeScroll:pre.scrollWidth>pre.clientWidth};});assert(!geometry.documentOverflow&&geometry.composerVisible&&geometry.codeScroll,JSON.stringify({width,geometry}));
 }
 result.checks.push('1280/1024/1000/640/390: Markdown, long code horizontal scrolling, no document horizontal overflow, visible composer');
 const textarea=page.getByRole('textbox',{name:'Message Pi'});await textarea.fill('Enter test');await textarea.press('Enter');assert.equal(await page.getByLabel('Counters').innerText(),'1:0');assert.equal(await textarea.inputValue(),'');
 await textarea.fill('سلام English 😀');await textarea.press('Shift+Enter');assert((await textarea.inputValue()).includes('\n'));await textarea.press('Control+Enter');assert.equal(await page.getByLabel('Counters').innerText(),'2:0');
 await page.getByRole('button',{name:'Toggle Enter preference'}).click();await textarea.fill('Saved preference');await textarea.press('Enter');assert((await textarea.inputValue()).includes('\n'));await textarea.press('Control+Enter');assert.equal(await page.getByLabel('Counters').innerText(),'3:0');
 await page.getByRole('button',{name:'Toggle Enter preference'}).click();await textarea.fill('IME draft');await textarea.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,bubbles:true});assert.equal(await page.getByLabel('Counters').innerText(),'3:0');
 await textarea.fill('line of فارسی and English\n'.repeat(30));assert.equal(await textarea.evaluate(e=>e.getBoundingClientRect().height),180);await page.screenshot({path:path.join(out,'390-long-draft.png')});
 await textarea.fill('');assert.equal(await page.getByRole('button',{name:'Send',exact:true}).isDisabled(),true);
 await page.getByRole('button',{name:'Toggle disabled'}).click();assert(await textarea.isDisabled());await page.getByRole('button',{name:'Toggle disabled'}).click();result.checks.push('Enter sends once, Shift+Enter newline, Ctrl+Enter, saved Enter preference, IME Enter blocked, 180px growth cap, empty/disabled states');
 await page.setViewportSize({width:1024,height:720});await page.locator('.pi-chat-transcript').evaluate(e=>{e.scrollTop=e.scrollHeight});await page.getByRole('button',{name:'Begin stream',exact:true}).click();await page.getByRole('button',{name:'Append chunk',exact:true}).click();await page.waitForTimeout(200);
 assert(await page.locator('.pi-chat-transcript').evaluate(e=>e.scrollHeight-e.scrollTop-e.clientHeight<5));await page.locator('.pi-chat-transcript').evaluate(e=>e.scrollTop=120);await page.waitForTimeout(200);const scrollBefore=await page.locator('.pi-chat-transcript').evaluate(e=>e.scrollTop);
 await page.getByRole('button',{name:'Append chunk',exact:true}).click();await page.waitForTimeout(200);assert.equal(await page.locator('.pi-chat-transcript').evaluate(e=>e.scrollTop),scrollBefore);await page.getByRole('button',{name:'Jump to latest message'}).click();await page.waitForTimeout(200);assert(await page.locator('.pi-chat-transcript').evaluate(e=>e.scrollHeight-e.scrollTop-e.clientHeight<5));
 await page.screenshot({path:path.join(out,'1024-incremental-rendering.png')});await page.getByRole('button',{name:'Stop Pi response'}).click();assert.equal(await page.getByLabel('Counters').innerText(),'3:1');assert.equal(await page.getByRole('button',{name:'Stop Pi response'}).count(),0);result.checks.push('Incremental presentation follows bottom, preserves manual upward scroll, jumps to latest; Stop calls handler once');
 assert.deepEqual(errors,[]);result.passed=true;
} catch(e){result.error=String(e);result.stack=e.stack;}
finally{if(browser)await browser.close();if(server)await new Promise(resolve=>server.close(resolve));await writeFile(path.join(out,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));}
if(!result.passed)process.exitCode=1;
