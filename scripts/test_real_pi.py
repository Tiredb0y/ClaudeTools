"""Exercise installed Pi with copied configuration and disposable transcripts; never log credentials."""
import hashlib,json,os,pathlib,queue,shutil,subprocess,tempfile,threading,time
ROOT=pathlib.Path(__file__).resolve().parents[1]
OUT=ROOT/'.build/acceptance/real-pi.json'
SOURCE=pathlib.Path.home()/'.pi/agent'
CLI=pathlib.Path(os.environ['APPDATA'])/'npm/node_modules/@earendil-works/pi-coding-agent/dist/cli.js'
def digest(p): return hashlib.sha256(p.read_bytes()).hexdigest()
class Rpc:
    def __init__(self,agent,workspace,sessions,file=None):
        args=[shutil.which('node'),str(CLI),'--mode','rpc','--no-extensions','--no-skills','--no-prompt-templates','--no-themes','--no-tools','--session-dir',str(sessions)]
        if file: args+=['--session',file]
        env=dict(os.environ); env['PI_CODING_AGENT_DIR']=str(agent); env['PI_CODING_AGENT_SESSION_DIR']=str(sessions)
        self.p=subprocess.Popen(args,cwd=workspace,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,encoding='utf-8'); self.q=queue.Queue(); self.events=[]; self.n=0
        def read():
            for line in self.p.stdout:
                try: self.q.put(json.loads(line))
                except ValueError: pass
        threading.Thread(target=read,daemon=True).start()
    def command(self,kind,**fields):
        self.n+=1; key=str(self.n); self.p.stdin.write(json.dumps({'id':key,'type':kind,**fields})+'\n'); self.p.stdin.flush(); return key
    def wait(self,predicate,timeout=45):
        end=time.monotonic()+timeout
        while time.monotonic()<end:
            try: r=self.q.get(timeout=min(1,max(.01,end-time.monotonic())))
            except queue.Empty:
                if self.p.poll() is not None: raise RuntimeError('Pi process exited')
                continue
            self.events.append(r)
            if predicate(r): return r
        raise TimeoutError('RPC observation deadline')
    def rpc(self,kind,**fields):
        key=self.command(kind,**fields); r=self.wait(lambda r:r.get('id')==key)
        if not r.get('success'): raise RuntimeError('Pi rejected '+kind)
        return r.get('data',{})
    def close(self):
        self.p.stdin.close()
        try: self.p.wait(timeout=15)
        except subprocess.TimeoutExpired: self.p.kill(); self.p.wait(timeout=5)

def main():
    protected={p:digest(p) for p in SOURCE.iterdir() if p.is_file() and p.name in ['auth.json','settings.json','models.json','models-store.json']}
    result={'runtime':'installed npm Pi','configurationCopied':True,'steps':{},'accepted':False}; current=None
    try:
        with tempfile.TemporaryDirectory(prefix='cloudtools-real-pi-') as td:
            base=pathlib.Path(td); agent=base/'agent'; agent.mkdir(); workspace=base/'workspace'; workspace.mkdir(); sessions=base/'sessions'; sessions.mkdir()
            for p in protected: shutil.copy2(p,agent/p.name)
            current=Rpc(agent,workspace,sessions); state=current.rpc('get_state'); result['steps']['startup']={'success':True,'provider':state.get('model',{}).get('provider'),'model':state.get('model',{}).get('id')}
            current.rpc('set_auto_retry',enabled=False)
            current.command('prompt',message='Reply with exactly CLOUDTOOLS_REAL_PI_OK. Do not call tools.')
            current.wait(lambda r:(r.get('event') if r.get('type')=='event' else r.get('type')) in ['agent_settled'],180)
            messages=current.rpc('get_messages').get('messages',[])
            text=' '.join(p.get('text','') for m in messages if m.get('role')=='assistant' for p in m.get('content',[]) if isinstance(p,dict))
            deltas=sum(1 for e in current.events if e.get('assistantMessageEvent',{}).get('type')=='text_delta')
            errors=[m for m in messages if m.get('role')=='assistant' and m.get('stopReason')=='error']
            result['steps']['provider']={'expectedReply': 'CLOUDTOOLS_REAL_PI_OK' in text,'textDeltaEvents':deltas,'assistantErrors':len(errors)}
            if errors:
                import re
                raw=' '.join(str(m.get('errorMessage','')) for m in errors)
                result['steps']['provider']['httpStatuses']=sorted(set(re.findall(r'(?:HTTP(?:/\S+)?|status(?: code)?)\s*[:=]?\s*([45]\d\d)\b',raw,re.I)))
                result['steps']['provider']['errorCategories']=[category for category,pattern in [('authentication',r'unauthori|api.?key|authentication|forbidden'),('quota',r'quota|credit|balance|billing|insufficient'),('connection',r'connect|network|fetch failed|timeout|timed out'),('model',r'model.*(?:not found|unavailable|unsupported)'),('capacity',r'overload|capacity|rate.?limit')] if re.search(pattern,raw,re.I)]
            if not result['steps']['provider']['expectedReply']:
                result['failedStage']='provider'
                current.close(); result['steps']['shutdown']={'exitCode':current.p.returncode}; current=None
                raise RuntimeError('Provider did not complete expected response')
            state=current.rpc('get_state'); file=state.get('sessionFile'); result['steps']['transcript']={'exists':bool(file and pathlib.Path(file).is_file()),'messageCount':len(messages)}
            current.command('prompt',message='Count from 1 to 80, one number per line. Do not use tools.')
            current.wait(lambda r:(r.get('event') if r.get('type')=='event' else r.get('type'))=='agent_start',30)
            current.rpc('prompt',message='Now reply exactly CLOUDTOOLS_FOLLOWUP_OK.',streamingBehavior='followUp')
            current.wait(lambda r:(r.get('event') if r.get('type')=='event' else r.get('type'))=='agent_settled',240)
            follow=current.rpc('get_messages').get('messages',[])
            result['steps']['followUp']={'observed':any('CLOUDTOOLS_FOLLOWUP_OK' in str(m.get('content')) for m in follow if m.get('role')=='assistant')}
            current.close(); result['steps']['shutdown']={'exitCode':current.p.returncode}; current=Rpc(agent,workspace,sessions,file); restored=current.rpc('get_messages').get('messages',[])
            result['steps']['resume']={'messageCount':len(restored),'preserved':len(restored)>=len(follow)}
            current.close(); current=None; result['accepted']=all([result['steps']['followUp']['observed'],result['steps']['resume']['preserved'],deltas>0])
    except Exception as e:
        result['failure']={'type':type(e).__name__,'stage':result.get('failedStage',list(result['steps'])[-1] if result['steps'] else 'startup')}
    finally:
        if current: current.close()
        result['originalConfigurationUnchanged']=all(digest(p)==h for p,h in protected.items()); OUT.write_text(json.dumps(result,indent=2)); print(json.dumps(result))

if __name__=='__main__': main()
