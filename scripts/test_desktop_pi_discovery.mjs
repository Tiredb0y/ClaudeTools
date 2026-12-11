// Schema-1 compatibility NEGATIVE regression against the current packaged schema-2 server.
// Original singleton-success failure is retained in regressions-attempt-1 and the revision baseline.
// Temp fixtures only: no production discovery, Desktop, queue, protected config or inference.
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
const helper=fileURLToPath(new URL('../desktop-pi-extension/package/server/bridge-pipe-client.exe',import.meta.url));
const context=JSON.parse(execFileSync(helper,['context'],{windowsHide:true,timeout:5000,encoding:'utf8'}));
const owner=JSON.parse(execFileSync(helper,['metadata',String(process.pid)],{windowsHide:true,timeout:5000,encoding:'utf8'}));
const directory=await mkdtemp(path.join(os.tmpdir(),'cloudtools-legacy-refusal-'));
const child=path.join(directory,`session-${context.sessionId}-${context.logonSid}`);await mkdir(child);
const id=randomUUID(),instance=randomUUID(),legacy=`\\\\.\\pipe\\CloudTools.PiDesktop.${id}`,v2=`\\\\.\\pipe\\CloudTools.PiDesktop.v2.${id}.${instance}`;
let jsonRequests=0,stderr='';const servers=[];const sockets=new Set();
const env={...process.env,CLOUDTOOLS_BRIDGE_DISCOVERY_DIR:directory};for(const k of ['PI_BRIDGE_PIPE','PI_BRIDGE_ID','PI_BRIDGE_INSTANCE'])delete env[k];
const client=new Client({name:'legacy-refusal-fixture',version:'1.0.0'});
const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../desktop-pi-extension/package/server/index.mjs',import.meta.url))],env,stderr:'pipe'});
transport.stderr?.on('data',d=>{stderr+=d;});
try{
 for(const name of [legacy,v2]){
  const server=net.createServer(socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));socket.on('data',()=>{jsonRequests++;socket.end('{}\n');});});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(name,resolve);});servers.push(server);
 }
 const old={schema:1,pipeName:legacy};await writeFile(path.join(directory,`${id}.json`),JSON.stringify(old));await writeFile(path.join(child,`${id}.json`),JSON.stringify(old));
 // All identity fields and v2 filename/namespace are otherwise current: schema alone must refuse.
 await writeFile(path.join(child,`${id}.${instance}.json`),JSON.stringify({schema:1,bridgeId:id,instanceId:instance,pipeName:v2,sessionId:context.sessionId,logonSid:context.logonSid,serverPid:process.pid,serverCreated:owner.created}));
 await client.connect(transport);
 assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),['get_pending_pi_messages','get_pi_bridge_status','send_reply_to_pi']);
 const r=await client.callTool({name:'get_pi_bridge_status',arguments:{}});assert.equal(r.isError,true);assert.match(r.content[0].text,/disconnected/);assert.equal(jsonRequests,0);assert.equal(stderr,'');
}finally{
 await client.close();for(const socket of sockets)socket.destroy();for(const server of servers)await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
console.log(JSON.stringify({status:'PASS',checks:['Legacy flat/schema-1 records and schema-1 record with otherwise current v2 identity rejected before JSON','Exactly three current tools; no automatic legacy discovery compatibility'],realWindowsNamedPipes:true,packagedMcpServer:true,actualDesktop:false,modelEvidence:false,productionDiscoveryTouched:false,genuineQueueTouched:false,temporaryDirectoryRemoved:true},null,2));
