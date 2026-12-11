// Protocol fixture ONLY. These events are not Claude model responses.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, appendFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import path from 'node:path';
const args=process.argv.slice(2);
if(args.includes('--version')) {console.log('2.1.337 (Claude Code) FIXTURE');process.exit(0);}
if(args.includes('--help')) {console.log('--output-format --include-partial-messages --resume --tools --strict-mcp-config --setting-sources --disable-slash-commands --permission-mode --allowedTools --settings --input-format stream-json');process.exit(0);}
if(args[0]==='auth') {console.log(JSON.stringify({loggedIn:true}));process.exit(0);}
let prompt='';for await(const chunk of process.stdin) prompt+=chunk;
let images=[];
if(args.includes('--input-format')) {
 const user=JSON.parse(prompt); if(user.type!=='user'||user.message?.role!=='user') throw Error('Invalid image protocol fixture');
 images=user.message.content.filter(c=>c.type==='image').map(c=>({mime:c.source.media_type,bytes:Buffer.from(c.source.data,'base64').length,sha256:(awaitHash(c.source.data))}));
 prompt=user.message.content.find(c=>c.type==='text').text;
}
function awaitHash(data){return createHash('sha256').update(Buffer.from(data,'base64')).digest('hex');}
const session=args.includes('--resume') ? args[args.indexOf('--resume')+1] : (await import('node:crypto')).randomUUID();
await appendFile(process.env.FIXTURE_TRACE,JSON.stringify({prompt,images,inputFormat:args.includes('--input-format')?'stream-json':'text',session,resumed:args.includes('--resume')})+'\n');
const send=(r)=>process.stdout.write(JSON.stringify(r)+'\n');
send({type:'system',subtype:'init',session_id:session,tools:['mcp__cloudtools__fs_write_file']});
if(prompt==='MALFORMED'){console.log('not-json SECRET_FIXTURE');setInterval(()=>{},1000);}
else if(prompt==='WRONG_SESSION'){send({type:'result',session_id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',is_error:false,result:'FIXTURE wrong identity'});}
else if(prompt==='APPROVAL'){
 const mcp=JSON.parse(args[args.indexOf('--mcp-config')+1]).mcpServers.cloudtools;
 const child=spawn(mcp.command,mcp.args,{env:{...process.env,...mcp.env},stdio:['pipe','pipe','ignore'],windowsHide:true});
 const pending=new Map();let id=0;
 createInterface({input:child.stdout}).on('line',line=>{const r=JSON.parse(line);pending.get(r.id)?.(r);pending.delete(r.id);});
 const rpc=(method,params={})=>new Promise(resolve=>{const n=++id;pending.set(n,resolve);child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params})+'\n');});
 await rpc('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'FIXTURE',version:'1'}});
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
 const reply=await rpc('tools/call',{name:'fs_write_file',arguments:{workspace_path:process.cwd(),file_path:'approved-fixture.txt',content:'APPROVED FIXTURE ONLY'}});
 send({type:'result',session_id:session,is_error:!!reply.result.isError,result:'FIXTURE tool result'});
 child.stdin.end();
}else if(prompt==='HANG'||prompt==='ORPHAN'){
 const code="const fs=require('fs');fs.writeFileSync(process.env.FIXTURE_PID,String(process.pid));setInterval(()=>fs.appendFileSync(process.env.FIXTURE_SENTINEL,'x'),100)";
 const descendant=spawn(process.execPath,['-e',code],{stdio:'ignore',env:process.env,windowsHide:true});descendant.unref();
 send({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'FIXTURE partial'}}});
 if(prompt==='HANG')setInterval(()=>{},1000);
 else{await new Promise(r=>setTimeout(r,500));send({type:'result',session_id:session,is_error:false,result:'FIXTURE complete'});}
}else{
 send({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'FIXTURE سلام'}}});
 send({type:'assistant',message:{content:[{type:'text',text:'FIXTURE سلام'}]}});
 // Test the final JSON record without a trailing newline.
 process.stdout.write(JSON.stringify({type:'result',session_id:session,is_error:false,result:'FIXTURE سلام'}));
}
