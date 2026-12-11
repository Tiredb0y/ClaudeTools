// Unit boundaries for the independent host, without model/provider claims.
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {build} from '../mcp-server/node_modules/esbuild/lib/main.js';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const temp=await mkdtemp(path.join(tmpdir(),'claude-protocol-'));
try{
 for(const module of ['claudeCodeProtocol','claudeCodeHost']) await build({entryPoints:[`mcp-server/src/${module}.ts`],outfile:path.join(temp,module+'.mjs'),bundle:true,format:'esm',platform:'node',target:'node22'});
 const {readLines}=await import(pathToFileURL(path.join(temp,'claudeCodeProtocol.mjs')).href);
 const {applyRecord}=await import(pathToFileURL(path.join(temp,'claudeCodeHost.mjs')).href);
 const test=(chunks,limit)=>new Promise(resolve=>{const s=new PassThrough(),lines=[];let failed=false;readLines(s,limit,l=>lines.push(l),()=>failed=true,()=>resolve({lines,failed}));for(const c of chunks)s.write(c);s.end();});
 assert.deepEqual(await test(['{"x":','1}\n','{"y":2}'],100),{lines:['{"x":1}','{"y":2}'],failed:false});
 assert.deepEqual(await test(['سلام'],4),{lines:[],failed:true});
 assert.deepEqual(await test(['x'.repeat(101)+'\n'],100),{lines:[],failed:true});
 assert.deepEqual(await test(['a\n','b\n','c\n'],1),{lines:['a','b','c'],failed:false});
 const s={id:'fixture',workspace:temp,title:'FIXTURE',status:'ready',messages:[],deltas:0};
 const r={result:false,streamText:'',assistantText:''};
 assert.throws(()=>applyRecord(s,r,null),/Invalid/);
 assert.throws(()=>applyRecord(s,r,{type:'system',subtype:'init',session_id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',tools:['Bash']}),/unexpected tools/);
 applyRecord(s,r,{type:'system',subtype:'init',session_id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',tools:['mcp__cloudtools__fs_read_file']});
 assert.throws(()=>applyRecord(s,r,{type:'result',session_id:s.sessionId,is_error:'false'}),/status/);
 applyRecord(s,r,{type:'result',session_id:s.sessionId,is_error:false,result:'FIXTURE'});
 assert.throws(()=>applyRecord(s,r,{type:'result',session_id:s.sessionId,is_error:false}),/duplicate/);
 console.log('PASS 8 focused boundaries: fragmented/final JSONL, UTF-8 byte limit, oversized lines, multiple bounded lines, malformed event, unexpected tools, result type, duplicate result. FIXTURE ONLY.');
}finally{await rm(temp,{recursive:true,force:true});}
