// Real installed Claude CLI contract in a disposable, unauthenticated profile.
// Saves allowlisted metadata only. This can NEVER establish real model acceptance.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
const root=process.cwd(),label=process.env.CLOUDTOOLS_TEST_ATTEMPT || 'contract-isolated';
assert(/^[a-zA-Z0-9_-]+$/.test(label),'Unsafe evidence label');
const out=path.join(root,'.build/claude-code-integration',label);
await mkdir(out,{recursive:true});
const resultPath=path.join(out,'real-cli-stream-contract.json');
// Reserve evidence before process execution; repeated labels must fail closed.
const {open}=await import('node:fs/promises');const reserved=await open(resultPath,'wx');await reserved.close();
const temp=await mkdtemp(path.join(tmpdir(),'claude-official-contract-'));
const cli=process.env.CLOUDTOOLS_TEST_CLAUDE_CLI || path.join(root,'.build/claude-code-prototype/runtime/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe');
const owner=process.env.CLOUDTOOLS_TEST_CLAUDE_OWNER || path.join(root,'.build/claude-code-integration/automated-attempt-3/fixture-owner.exe');
assert(path.isAbsolute(cli)&&path.isAbsolute(owner),'Explicit absolute CLI and owner paths required');
const token=randomBytes(32).toString('hex');
const gate=createServer((req,res)=>{res.writeHead(403,{'content-type':'application/json'});res.end('{"allowed":false}');});
const result={passed:false,realExecutable:true,globalProfileProbed:false,authenticatedModelAcceptance:false,modelStatus:'BLOCKED: isolated authentication unavailable'};
let child,timer;
try{
 assert(!['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN'].some(k=>process.env[k]));
 await new Promise(r=>gate.listen(0,'127.0.0.1',r));
 const env={...process.env,CLAUDE_CONFIG_DIR:path.join(temp,'profile'),DISABLE_AUTOUPDATER:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'};await mkdir(env.CLAUDE_CONFIG_DIR);
 const mcp={mcpServers:{cloudtools:{command:process.execPath,args:[path.join(root,'mcp-server/claude-dist/claudeCodeMcpProxy.mjs'),path.join(root,'mcp-server/claude-dist/index.mjs'),temp],env:{CLOUDTOOLS_CLAUDE_GATE:`http://127.0.0.1:${gate.address().port}/permission`,CLOUDTOOLS_CLAUDE_GATE_TOKEN:token}}}};
 const args=['-p','--output-format','stream-json','--verbose','--include-partial-messages','--tools','','--strict-mcp-config','--mcp-config',JSON.stringify(mcp),'--setting-sources','','--disable-slash-commands','--permission-mode','default','--allowedTools','mcp__cloudtools__*','--settings',JSON.stringify({disableAllHooks:true})];
 child=spawn(owner,['--claude-code-process-owner',cli,...args],{env,cwd:temp,stdio:['pipe','pipe','pipe'],windowsHide:true});
 let stdout='';child.stdout.on('data',c=>{if(stdout.length<2_000_000)stdout+=c;});child.stderr.resume();
 timer=setTimeout(()=>child.kill(),60000);child.stdin.end('Reply with CLOUDTOOLS_REAL_CLAUDE_ACCEPTANCE only. Do not use tools.');
 result.exitCode=await new Promise((resolve,reject)=>{child.on('close',resolve);child.on('error',reject);});clearTimeout(timer);
 const records=stdout.trim().split('\n').map(line=>JSON.parse(line));
 result.recordTypes=records.map(r=>r.type);
 const init=records.find(r=>r.type==='system'&&r.subtype==='init');assert(init,'Missing authentic CLI initialization');
 result.reportedTools=init.tools;result.sessionIdPresent=typeof init.session_id==='string';
 const names=['fs_read_file','fs_write_file','fs_edit_file','fs_delete_file','fs_list_directory','fs_search_files','fs_grep','shell_execute','pi_get_status','pi_list_sessions'].map(x=>'mcp__cloudtools__'+x);
 assert.deepEqual([...init.tools].sort(),names.sort());
 const final=records.find(r=>r.type==='result');assert(final?.is_error===true,'Unexpected real-provider result; keep model acceptance separate');assert.notEqual(result.exitCode,0);
 result.resultIsError=final.is_error;result.resultSubtype=final.subtype;result.partialTextDeltas=records.filter(r=>r.type==='stream_event'&&r.event?.delta?.type==='text_delta').length;
 result.passed=true;
}catch(error){result.error=String(error);process.exitCode=1;}
finally{
 clearTimeout(timer);if(child&&child.exitCode===null)child.kill();gate.closeAllConnections();if(gate.listening)await new Promise(r=>gate.close(r));
 await rm(temp,{recursive:true,force:true,maxRetries:20,retryDelay:200});result.disposableProfileRemoved=true;
 await writeFile(resultPath,JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}
