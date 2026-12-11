// Meaningful lifecycle/permission regressions. All simulated CLI events are labeled FIXTURE.
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const OUT=path.join(ROOT,'.build/claude-code-integration',process.env.CLOUDTOOLS_TEST_ATTEMPT || 'automated-attempt-2');
const temp=await mkdtemp(path.join(tmpdir(),'cloudtools-claude-integration-'));
const resources=process.env.CLOUDTOOLS_TEST_CLAUDE_RESOURCES||path.join(ROOT,'mcp-server/claude-dist');
const result={passed:false,modelEvidence:false,checks:[]};
const children=[];
let client;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=15000)=>{const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await delay(80);}throw Error('Observation deadline');};
const check=name=>result.checks.push(name);
const rustPath=p=>JSON.stringify(p.replace(/\\/g,'/'));
const owner=process.env.CLOUDTOOLS_TEST_CLAUDE_OWNER || path.join(OUT,'fixture-owner.exe'),cli=path.join(temp,'fixture-cli.exe');
async function compile(source,target){const file=target+'.rs';await writeFile(file,source);const r=spawnSync('rustc',['--edition','2024','--crate-name','claude_fixture',file,'-o',target],{encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);}
await mkdir(OUT,{recursive:true});
try{
 if(!process.env.CLOUDTOOLS_TEST_CLAUDE_OWNER) await compile(`#[path=${rustPath(path.join(ROOT,'src-tauri/src/claude_code_job.rs'))}] mod claude_code_job;\n#[path=${rustPath(path.join(ROOT,'src-tauri/src/claude_code_owner.rs'))}] mod claude_code_owner;\nfn main(){claude_code_owner::run_if_requested();std::process::exit(75);}`,owner);
 await compile(`fn main(){let code=std::process::Command::new(std::env::var_os("FIXTURE_NODE").unwrap()).arg(std::env::var_os("FIXTURE_SCRIPT").unwrap()).args(std::env::args_os().skip(1)).status().unwrap().code().unwrap_or(1);std::process::exit(code);}`,cli);
 check(process.env.CLOUDTOOLS_TEST_CLAUDE_OWNER ? 'Using actual packaged CloudTools executable as the Windows job owner' : 'Compiled the actual Windows job/owner modules into a fixture-only harness');
 const workspace=path.join(temp,'workspace with spaces سلام');await mkdir(workspace);
 const data=path.join(temp,'data');
 const trace=path.join(temp,'trace.jsonl'),pidfile=path.join(temp,'descendant.pid'),sentinel=path.join(temp,'sentinel.txt');
 const env={...process.env,CLOUDTOOLS_CLAUDE_OWNER:owner,CLOUDTOOLS_CLAUDE_DATA:data,CLOUDTOOLS_CLAUDE_CODE:cli,FIXTURE_NODE:process.execPath,FIXTURE_SCRIPT:path.join(ROOT,'scripts/fixtures/claude-code-cli.mjs'),FIXTURE_TRACE:trace,FIXTURE_PID:pidfile,FIXTURE_SENTINEL:sentinel};
 const launch=()=>{
  const child=spawn(owner,['--claude-code-process-owner',process.execPath,path.join(resources,'claudeCodeHost.mjs')],{env,stdio:['pipe','pipe','ignore'],windowsHide:true});children.push(child);
  let serial=0;const pending=new Map();
  createInterface({input:child.stdout}).on('line',line=>{const r=JSON.parse(line),p=pending.get(r.id);if(p){clearTimeout(p.timer);pending.delete(r.id);p.resolve(r);}});
  const closed=new Promise(resolve=>child.on('close',code=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Owned host closed'));}pending.clear();resolve(code);}));
  const request=(action,input={})=>new Promise((resolve,reject)=>{const id=++serial;const timer=setTimeout(()=>{pending.delete(id);reject(Error('RPC timeout '+action));},30000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,action,input})+'\n');});
  return{child,request,closed};
 };
 const state=async()=>{const r=await client.request('snapshot');assert(!r.error,r.error);return r.result;};
 const selected=s=>s.sessions.find(x=>x.id===s.selected);
 const finish=()=>until(async()=>{const s=await state();return !s.running&&s;});
 const dead=pid=>{try{process.kill(pid,0);return false;}catch{return true;}};
 const trackedPid=async()=>Number(await until(async()=>{try{return await readFile(pidfile,'utf8');}catch{return'';}}));
 client=launch();let r=await client.request('probe');assert(r.result.installation.authenticated);assert.match(r.result.installation.version,/FIXTURE/);
 r=await client.request('create',{workspace});const first=r.result.selected;
 r=await client.request('create',{workspace});const second=r.result.selected;assert.notEqual(first,second);
 await client.request('select',{id:first});
 r=await client.request('send',{message:'COMPLETE'});assert(!r.error,r.error);
 let s=await finish();assert.equal(selected(s).status,'completed',JSON.stringify(selected(s)));assert.equal(selected(s).messages.at(-1).text,'FIXTURE سلام');assert.equal(selected(s).deltas,1);const sessionId=selected(s).sessionId;
 await client.request('send',{message:'COMPLETE'});s=await finish();assert.equal(selected(s).sessionId,sessionId);assert.equal(selected(s).messages.length,4);
 const traces=(await readFile(trace,'utf8')).trim().split('\n').map(JSON.parse);assert.equal(traces[1].resumed,true);assert.equal(traces[1].session,sessionId);
 check('Structured partials, Unicode, non-newline final record and exact explicit resume preserve one transcript');
 await client.request('select',{id:second});assert.equal(selected(await state()).messages.length,0);
 const image=Buffer.alloc(1_048_576,17);Buffer.from('89504e470d0a1a0a','hex').copy(image);
 const images=[{type:'image',mimeType:'image/png',data:image.toString('base64')}];
 const beforeImages=(await readFile(trace,'utf8')).trim().split('\n').length;
 assert.match((await client.request('send',{message:'FIXTURE IMAGE',images,expectedSession:first})).error,/conversation changed/);
 assert.equal((await readFile(trace,'utf8')).trim().split('\n').length,beforeImages);
 r=await client.request('send',{message:'FIXTURE IMAGE\n\nسلام',images,expectedSession:second});assert(!r.error,r.error);s=await finish();assert.equal(selected(s).status,'completed');
 const imageTrace=JSON.parse((await readFile(trace,'utf8')).trim().split('\n').at(-1));assert.equal(imageTrace.inputFormat,'stream-json');assert.equal(imageTrace.prompt,'FIXTURE IMAGE\n\nسلام');assert.deepEqual(imageTrace.images,[{mime:'image/png',bytes:image.length,sha256:createHash('sha256').update(image).digest('hex')}]);
 check('FIXTURE ONLY: 1 MiB image bytes cross the real Windows owner/host and stream-json stdin unchanged; stale expectedSession refuses without CLI inference');
 await client.request('select',{id:first});
 await client.request('send',{message:'MALFORMED'});s=await finish();assert.equal(selected(s).status,'error');assert.match(selected(s).error,/invalid structured/);assert(!JSON.stringify(s).includes('SECRET_FIXTURE'));
 await client.request('send',{message:'WRONG_SESSION'});s=await finish();assert.equal(selected(s).status,'error');assert.match(selected(s).error,/identity/);assert.equal(selected(s).sessionId,sessionId);
 check('Malformed/raw output is not forwarded; mismatched result identity fails without overwriting the resume ID');
 await client.request('send',{message:'APPROVAL'});
 s=await until(async()=>{const s=await state();return s.approvals.length&&s;});assert.equal(s.approvals[0].tool,'fs_write_file');
 assert.equal((await client.request('send',{message:'COMPLETE'})).error,'A Claude Code run is already active');
 assert.match((await client.request('select',{id:second})).error,/Stop/);
 assert.match((await client.request('approve',{id:'stale',allow:true})).error,/expired/);
 await client.request('approve',{id:s.approvals[0].id,allow:false});s=await finish();await assert.rejects(readFile(path.join(workspace,'approved-fixture.txt')));assert.equal(selected(s).tools.at(-1).status,'denied');
 await client.request('send',{message:'APPROVAL'});s=await until(async()=>{const s=await state();return s.approvals.length&&s;});
 await client.request('approve',{id:s.approvals[0].id,allow:true});s=await finish();assert.equal(await readFile(path.join(workspace,'approved-fixture.txt'),'utf8'),'APPROVED FIXTURE ONLY');assert.equal(selected(s).tools.at(-1).status,'completed');
 check('Actual proxy/server writes require exact per-run approval; deny, stale IDs, duplicate send and session contention fail closed');
 const approvedFile=path.join(workspace,'approved-fixture.txt');await rm(approvedFile);
 if(!process.env.CLOUDTOOLS_TEST_SKIP_EXPIRY){
 await client.request('send',{message:'APPROVAL'});s=await until(async()=>{const s=await state();return s.approvals.length&&s;});const expiring=s.approvals[0].id;
 await until(async()=>{const s=await state();return !s.approvals.length&&!s.running&&s;},130000);
 assert.match((await client.request('approve',{id:expiring,allow:true})).error,/expired/);await assert.rejects(readFile(approvedFile));
 check('Real 120-second approval expiry performs no write and invalidates the old decision');
 }
 await client.request('send',{message:'APPROVAL'});await until(async()=>{const s=await state();return s.approvals.length;});await client.request('cancel');await assert.rejects(readFile(approvedFile));
 check('Cancellation while awaiting consent performs no write');
 const unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});children.push(unrelated);
 await client.request('send',{message:'HANG'});const descendant=await trackedPid();assert(!dead(descendant));
 await until(async()=>{try{return (await stat(sentinel)).size>0;}catch{return false;}});
 r=await client.request('cancel');assert(!r.error,r.error);assert.equal(selected(r.result).status,'cancelled');assert.match(selected(r.result).messages.at(-1).text,/FIXTURE partial/);
 await until(()=>dead(descendant));const bytes=(await stat(sentinel)).size;await delay(350);assert.equal((await stat(sentinel)).size,bytes);assert(!dead(unrelated.pid));
 check('Cancel confirms owned process-tree death, stops descendant writes, retains partial output and preserves an unrelated process');
 await rm(pidfile);await client.request('send',{message:'ORPHAN'});const orphan=await trackedPid();s=await finish();assert.equal(selected(s).status,'completed');await until(()=>dead(orphan));
 check('Normal CLI exit closes its job and removes descendants even when the fixture leaves a child running');
 await client.request('send',{message:'COMPLETE'});s=await finish();assert.equal(selected(s).status,'completed');
 await client.request('shutdown');assert.equal(await client.closed,0);
 client=launch();s=await state();assert.equal(s.selected,first);assert.equal(s.sessions.length,2);assert.equal(selected(s).sessionId,sessionId);
 check('Successful post-cancel turn and app-store restart retain independent conversation selection/history');
 await rm(pidfile);await client.request('send',{message:'HANG'});const crashed=await trackedPid();await delay(1200);const before=(await readFile(trace,'utf8')).split('\n').length;
 client.child.kill();await client.closed;await until(()=>dead(crashed));
 client=launch();s=await state();assert.equal(selected(s).status,'interrupted');assert.match(selected(s).error,/not replayed/);assert.match(selected(s).messages.at(-1).text,/FIXTURE partial/);assert.equal((await readFile(trace,'utf8')).split('\n').length,before);
 check('Host/job crash stops descendants; durable partial checkpoint recovers as interrupted without prompt replay');
 await client.request('shutdown');await client.closed;
 const saved=path.join(data,'conversations.json');const invalid='{invalid-store';await writeFile(saved,invalid);
 client=launch();assert.notEqual(await client.closed,0);assert.equal(await readFile(saved,'utf8'),invalid);
 check('Malformed history is preserved byte-for-byte and blocks startup');
 result.passed=true;
}catch(error){result.error=String(error);process.exitCode=1;}
finally{
 for(const child of children)if(child.exitCode===null){child.stdin?.end();}
 await delay(300);
 for(const child of children)if(child.exitCode===null){child.kill();await delay(50);}
 await rm(temp,{recursive:true,force:true,maxRetries:20,retryDelay:200});result.disposableDataRemoved=true;
 await writeFile(path.join(OUT,'automated-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}
