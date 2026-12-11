"""Real installed Pi + standalone bridge/MCP/terminal acceptance in disposable storage.
Never retain provider text, bearer tokens, credential copies, or raw error messages.
"""
import hashlib,json,os,pathlib,queue,shutil,socket,subprocess,tempfile,threading,time,urllib.request,urllib.error
from provider_failure_metadata import provider_failures
ROOT=pathlib.Path(__file__).resolve().parents[1]
OUT=ROOT/'.build/acceptance/real-bridge.json'
def digest(p): return hashlib.sha256(p.read_bytes()).hexdigest()
class Mcp:
    def __init__(self,bundle,env,workspace):
        self.p=subprocess.Popen([shutil.which('node'),str(bundle),'--workspace',str(workspace)],env=env,cwd=bundle.parent,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,encoding='utf-8'); self.q=queue.Queue(); self.n=0
        def read():
            for line in self.p.stdout:
                try: self.q.put(json.loads(line))
                except ValueError: pass
        threading.Thread(target=read,daemon=True).start()
        self.call('initialize',{'protocolVersion':'2024-11-05','capabilities':{},'clientInfo':{'name':'acceptance','version':'1'}})
        self.p.stdin.write(json.dumps({'jsonrpc':'2.0','method':'notifications/initialized'})+'\n'); self.p.stdin.flush()
    def call(self,method,params):
        self.n+=1; self.p.stdin.write(json.dumps({'jsonrpc':'2.0','id':self.n,'method':method,'params':params})+'\n'); self.p.stdin.flush()
        end=time.monotonic()+65
        while time.monotonic()<end:
            r=self.q.get(timeout=65)
            if r.get('id')==self.n:
                assert 'error' not in r, 'MCP protocol rejection'
                return r['result']
        raise TimeoutError('MCP response')
    def tool(self,name,args,ok=True):
        r=self.call('tools/call',{'name':name,'arguments':args}); assert bool(r.get('isError'))!=ok, 'MCP tool result differs'
        return json.loads(r['content'][0]['text'])
    def close(self):
        self.p.stdin.close()
        try:self.p.wait(timeout=8)
        except subprocess.TimeoutExpired:self.p.terminate(); self.p.wait(timeout=5)

def main():
    source=pathlib.Path.home()/'.pi/agent'; protected={p:digest(p) for p in source.iterdir() if p.name in ['auth.json','settings.json','models.json','models-store.json']}
    result={'runtime':'installed npm Pi','standaloneBundles':True,'steps':{},'accepted':False}; bridge=None; mcp=None; terminal=None; stage='setup'; state={}; temp=tempfile.TemporaryDirectory(prefix='cloudtools-real-bridge-')
    try:
        base=pathlib.Path(temp.name); env=dict(os.environ)
        for key,name in [('LOCALAPPDATA','local'),('PI_CHATS_HOME','config'),('PI_CODING_AGENT_DIR','agent'),('PI_CODING_AGENT_SESSION_DIR','sessions')]:
            p=base/name;p.mkdir();env[key]=str(p)
        for key in ['PI_SESSION_ID','PI_SESSION_FILE','FCC_PI_EXECUTABLE']:env.pop(key,None)
        for p in protected:shutil.copy2(p,base/'agent'/p.name)
        a=base/'workspace-a';b=base/'workspace-b';a.mkdir();b.mkdir(); bundles=base/'standalone';bundles.mkdir()
        for name in ['index.mjs','agentBridge.mjs','terminal.mjs']:shutil.copy2(ROOT/'mcp-server/dist'/name,bundles/name)
        with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
        env['CLOUDTOOLS_BRIDGE_PORT']=str(port);env['CLOUDTOOLS_WORKSPACE']=str(a)
        bridge_script=str(bundles/'agentBridge.mjs')
        if os.name=='nt':bridge_script=chr(92)*2+'?'+chr(92)+bridge_script
        bridge=subprocess.Popen([shutil.which('node'),bridge_script],cwd=bundles,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        statepath=base/'local/CloudTools/agent-bridge.json'
        def api(route,body=None,auth=True):
            headers={'content-type':'application/json'}
            if auth:headers['authorization']='Bearer '+state['token']
            req=urllib.request.Request(f'http://127.0.0.1:{port}'+route,headers=headers,data=None if body is None else json.dumps(body).encode())
            with urllib.request.urlopen(req,timeout=40) as response:return json.load(response)
        def until(predicate,seconds=65):
            end=time.monotonic()+seconds
            while time.monotonic()<end:
                try:
                    v=predicate()
                    if v:return v
                except (OSError,ValueError):pass
                time.sleep(.3)
            raise TimeoutError(stage)
        def snapshot():return api('/api/v1/state')
        def rpc(command,**fields):return api('/api/v1/rpc',{'command':command,'fields':fields})
        def settled(since,seconds=180):
            return until(lambda: next((e for e in api(f'/api/v1/recent-events?since={since}')['events'] if (e['record'].get('event') if e['record'].get('type')=='event' else e['record'].get('type'))=='agent_settled'),None),seconds)
        def cursor():return api('/api/v1/recent-events')['latest']
        def text(s):return ' '.join(part.get('text','') for m in s.get('messages',[]) if m.get('role')=='assistant' for part in m.get('content',[]) if isinstance(part,dict))
        stage='startup';until(lambda:statepath.exists());state=json.loads(statepath.read_text());snap=until(lambda:(s if (s:=snapshot())['status']=='ready' else None));initial=snap['process']['pid'];session=snap['sessionId'];rpc('set_auto_retry',enabled=False)
        result['steps'][stage]={'success':True,'singlePid':initial,'provider':snap['state']['model']['provider'],'model':snap['state']['model']['id']}
        stage='authorization'
        try:api('/api/v1/state',auth=False);raise AssertionError('Unauthenticated request allowed')
        except urllib.error.HTTPError as error:assert error.code==401
        result['steps'][stage]={'unauthenticatedRejected':True}
        stage='standaloneMcp';mcp=Mcp(bundles/'index.mjs',env,a);tools=mcp.call('tools/list',{})['tools'];assert len(tools)>=15
        started=mcp.tool('pi_start_session',{'workspace_path':str(a)});assert started['pid']==initial
        mcp.tool('fs_write_file',{'workspace_path':str(a),'file_path':'acceptance.txt','content':'before'})
        mcp.tool('fs_edit_file',{'workspace_path':str(a),'file_path':'acceptance.txt','edits':[{'oldText':'before','newText':'after'}]})
        assert 'after' in str(mcp.tool('fs_read_file',{'workspace_path':str(a),'file_path':'acceptance.txt'}))
        mcp.tool('fs_read_file',{'workspace_path':str(a),'file_path':'../agent/auth.json'},False)
        shell=mcp.tool('shell_execute',{'workspace_path':str(a),'command':'echo ACCEPTANCE_SHELL_OK'});assert 'ACCEPTANCE_SHELL_OK' in str(shell)
        mcp.tool('shell_execute',{'workspace_path':str(b),'command':'echo MUST_NOT_RUN'},False)
        result['steps'][stage]={'toolCount':len(tools),'samePiPid':True,'fileWriteEditRead':True,'traversalRejected':True,'shellExecuted':True,'wrongWorkspaceRejected':True}
        stage='mcpPrompt';since=cursor();mcp.tool('pi_send_message',{'session_id':session,'message':'Reply exactly CLOUDTOOLS_BRIDGE_OK. Do not use tools.'});settled(since);snap=snapshot();assert 'CLOUDTOOLS_BRIDGE_OK' in text(snap);assert snap['process']['pid']==initial
        file=snap['sessionFile'];assert pathlib.Path(file).is_file();result['steps'][stage]={'providerReply':True,'samePiPid':True,'transcriptExists':True}
        stage='terminal';terminal=subprocess.Popen([shutil.which('node'),str(bundles/'terminal.mjs')],cwd=bundles,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,encoding='utf-8');q=queue.Queue()
        def read_terminal():
            for line in terminal.stdout:q.put(line)
        threading.Thread(target=read_terminal,daemon=True).start();banner=''
        end=time.monotonic()+15
        while 'Commands:' not in banner and time.monotonic()<end:banner+=q.get(timeout=15)
        assert str(initial) in banner and session in banner
        since=cursor();terminal.stdin.write('Reply exactly CLOUDTOOLS_TERMINAL_OK. Do not use tools.\n');terminal.stdin.flush();settled(since);assert 'CLOUDTOOLS_TERMINAL_OK' in text(snapshot())
        terminal.stdin.write('/quit\n');terminal.stdin.flush();terminal.wait(timeout=15);assert terminal.returncode==0 and snapshot()['process']['pid']==initial;terminal=None
        mcp.close();assert mcp.p.returncode==0 and snapshot()['process']['pid']==initial;mcp=None
        result['steps'][stage]={'samePiPid':True,'realPromptCompleted':True,'quitExitCode':0,'mcpEofExitCode':0,'bridgeSurvivedDisconnects':True}
        stage='switchAndResume';api('/api/v1/chat/connect',{'sessionFile':None,'cwd':str(b)});other=snapshot();assert other['sessionId']!=session and pathlib.Path(other['workspacePath']).resolve()==b.resolve()
        api('/api/v1/chat/connect',{'sessionFile':file,'cwd':str(a)});restored=snapshot();assert restored['sessionId']==session and 'CLOUDTOOLS_TERMINAL_OK' in text(restored);result['steps'][stage]={'switchedWorkspace':True,'restoredSessionId':True,'transcriptPreserved':True}
        stage='abort';since=cursor();api('/api/v1/prompt',{'message':'Write 300 numbered lines explaining counting. Do not use tools.'});until(lambda:snapshot()['state'].get('isStreaming'));api('/api/v1/abort',{});settled(since);assert not snapshot()['state'].get('isStreaming');result['steps'][stage]={'settled':True}
        stage='crashRecovery';old=snapshot();subprocess.run(['taskkill.exe','/PID',str(old['process']['pid']),'/T','/F'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
        recovered=until(lambda:(s if (s:=snapshot())['status']=='ready' and s['process']['pid']!=old['process']['pid'] else None),90);assert recovered['sessionId']==session and 'CLOUDTOOLS_TERMINAL_OK' in text(recovered);result['steps'][stage]={'newPiPid':True,'sameBridgePid':bridge.poll() is None,'sameSessionId':True,'transcriptPreserved':True}
        stage='shutdown';api('/api/v1/shutdown',{});bridge.wait(timeout=20);assert bridge.returncode==0 and not statepath.exists();result['steps'][stage]={'exitCode':0,'stateRemoved':True};result['accepted']=True
    except Exception as error:
        result['failure']={'stage':stage,'type':type(error).__name__}
        if bridge and bridge.poll() is None and state:
            try:
                failed=snapshot(); result['failure']['providerFailures']=provider_failures(failed); result['failure']['bridgeStatus']=failed.get('status'); result['failure']['recovery']=failed.get('recovery'); result['failure']['piRunning']=bool((failed.get('process') or {}).get('running')); result['failure']['eventTypes']=[e['record'].get('type') for e in failed.get('events',[])][-35:]
            except Exception:pass
        safe_log=base/'local/CloudTools/logs/agent-bridge.log'
        if safe_log.exists():shutil.copy2(safe_log,OUT.with_name('real-bridge-redacted.log'))
    finally:
        if terminal and terminal.poll() is None:terminal.terminate();terminal.wait(timeout=5)
        if mcp:mcp.close()
        if bridge and bridge.poll() is None:
            try:api('/api/v1/shutdown',{});bridge.wait(timeout=20)
            except Exception:subprocess.run(['taskkill.exe','/PID',str(bridge.pid),'/T','/F'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        result['originalConfigurationUnchanged']=all(digest(p)==h for p,h in protected.items())
        try:temp.cleanup();result['disposableCredentialsRemoved']=True
        except OSError:result['disposableCredentialsRemoved']=False
        OUT.write_text(json.dumps(result,indent=2));print(json.dumps(result))
    return 0 if result['accepted'] else 1
if __name__=='__main__':raise SystemExit(main())
