// Actual Settings handlers/effect callbacks; all IPC, dialogs and events are mocked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const text=fs.readFileSync(path.join(root,'src/components/Settings.tsx'),'utf8');
const source=ts.createSourceFile('Settings.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const wanted=new Set(['loadMaintenanceStatus','startMaintenance','install']);
const handlers=new Map();
function visit(node){
  if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&wanted.has(node.name.text)&&node.initializer) handlers.set(node.name.text,node.initializer.getText(source));
  ts.forEachChild(node,visit);
}
visit(source);
assert.equal(handlers.size,3);
const compiled=ts.transpileModule(`(() => { ${[...handlers].map(([name,body])=>`const ${name} = ${body};`).join('\n')} return {loadMaintenanceStatus,startMaintenance,install}; })()`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
assert(!(compiled.diagnostics??[]).some(d=>d.category===ts.DiagnosticCategory.Error));
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function fixture(){
 const values={maintenanceError:'',maintenanceStatusError:'',maintenance:null,maintenanceReady:true};
 const events=new Map(),calls=[],dialogs=[],unlistened=[];
 const context={disposed:false,cleanup:undefined,maintenanceReady:true,maintenanceJobRef:{current:''},maintenanceStartingRef:{current:false},maintenanceStatusEpoch:{current:0},updateScope:'',directNetwork:false,crypto:{randomUUID:()=> 'fixture-job'},
  invoke:async(command,args)=>{calls.push({command,args});return command==='pi_maintenance_start'?'fixture-job':{installed:true};},
  confirmDialog:async()=>true,
  listen:async(name,callback)=>{events.set(name,callback);return ()=>unlistened.push(name);},
 };
 for(const name of ['MaintenanceError','MaintenanceStatusError','Maintenance','MaintenanceReady','MaintenanceLog','MaintenanceResult','MaintenanceJob','MaintenanceOperation']) context['set'+name]=value=>{const key=name[0].toLowerCase()+name.slice(1);values[key]=typeof value==='function'?value(values[key]??[]):value;};
 const api=vm.runInNewContext(compiled.outputText,context,{timeout:1000});
 return {context,api,values,events,calls,dialogs,unlistened};
}
const tests=[];
function test(name,fn){tests.push({name,fn});}
const tick=async()=>{for(let i=0;i<6;i++)await Promise.resolve();};
test('exit failure survives successful status refresh',async()=>{
 const f=fixture();await f.api.install();f.context.maintenanceJobRef.current='fixture-job';
 f.events.get('pi-maintenance-exit')({payload:{jobId:'fixture-job',code:2}});await tick();
 assert.match(f.values.maintenanceError,/code 2/);
});
test('old status response cannot overwrite a newer maintenance operation',async()=>{
 const f=fixture(),pending=deferred();f.context.invoke=async(command,args)=>{f.calls.push({command,args});return command==='pi_maintenance_status'?pending.promise:'fixture-job';};
 const status=f.api.loadMaintenanceStatus();await tick();await f.api.startMaintenance('install');pending.resolve({installed:false,detail:'stale'});await status;
 assert.notEqual(f.values.maintenance?.detail,'stale');
});
test('two uninstall clicks share one unresolved consent admission',async()=>{
 const f=fixture(),pending=deferred();f.context.confirmDialog=()=>{f.dialogs.push('consent');return pending.promise;};
 const first=f.api.startMaintenance('uninstall'),second=f.api.startMaintenance('uninstall');await tick();assert.equal(f.calls.length,0);
 pending.resolve(true);await Promise.all([first,second]);assert.equal(f.dialogs.length,1);assert.equal(f.calls.filter(c=>c.command==='pi_maintenance_start').length,1);
});
test('maintenance does not start before event subscriptions are ready',async()=>{
 const f=fixture();f.context.maintenanceReady=false;await f.api.startMaintenance('install');assert.equal(f.calls.length,0);assert.match(f.values.maintenanceError,/event|monitor|ready/i);
});
test('status refresh does not submit discovery while an operation is active',async()=>{
 const f=fixture();f.context.maintenanceJobRef.current='active';await f.api.loadMaintenanceStatus();assert.equal(f.calls.length,0);
});
test('status failure is separate from the retained operation failure',async()=>{
 const f=fixture();f.values.maintenanceError='operation failed';f.context.invoke=async()=>{throw Error('discovery failed');};await f.api.loadMaintenanceStatus();
 assert.equal(f.values.maintenanceError,'operation failed');assert.match(f.values.maintenanceStatusError,/discovery failed/);
});
test('partial subscription failure releases every installed listener',async()=>{
 const f=fixture();let count=0;f.context.listen=async(name,callback)=>{if(++count===2)throw Error('fixture listener failure');f.events.set(name,callback);return ()=>f.unlistened.push(name);};
 await f.api.install();await tick();assert.equal(f.unlistened.length,f.events.size);assert.equal(f.values.maintenanceReady,false);
});
test('cancelled and rejected consent release startup admission without IPC',async()=>{
 for(const reject of [false,true]){const f=fixture();f.context.confirmDialog=async()=>{if(reject)throw Error('consent failed');return false;};await f.api.startMaintenance('uninstall');assert.equal(f.calls.length,0);assert.equal(f.context.maintenanceStartingRef.current,false);assert.equal(f.context.maintenanceJobRef.current,'');}
});
test('events from a different job do not mutate current operation state',async()=>{
 const f=fixture();await f.api.install();f.context.maintenanceJobRef.current='current';
 f.events.get('pi-maintenance-result')({payload:{jobId:'stale',record:{success:false,message:'wrong'}}});
 f.events.get('pi-maintenance-exit')({payload:{jobId:'stale',code:2}});await tick();assert.equal(f.context.maintenanceJobRef.current,'current');assert.equal(f.values.maintenanceError,'');assert.equal(f.calls.length,0);
});
const results=[];
for(const {name,fn}of tests){try{await fn();results.push({name,status:'PASS'});}catch(error){results.push({name,status:'FAIL',error:String(error)});}}
console.log(JSON.stringify({status:results.every(r=>r.status==='PASS')?'PASS':'FAIL',cases:results.length,results,scope:'Actual TSX handlers with all IPC/dialogs/events mocked; no product or maintenance launch'},null,2));
if(results.some(r=>r.status==='FAIL'))process.exitCode=1;
