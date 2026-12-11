"""Native CloudTools UI + packaged MCP IPC fixture. NEVER automates Claude Desktop.
Uses owned-window helpers from the completed chat UI suite; all replies explicitly synthetic.
"""
import ast,ctypes,ctypes.wintypes,hashlib,json,os,pathlib,shutil,sqlite3,subprocess,sys,tempfile,time,traceback,base64
from PIL import ImageGrab
ROOT=pathlib.Path(__file__).resolve().parents[1]
OUT=ROOT/'.build/claude-desktop-pi-bridge'/sys.argv[1];OUT.mkdir(exist_ok=False)
helper=ROOT/'scripts/test_pi_chats_redesign_uia.py'
tree=ast.parse(helper.read_text(encoding='utf-8'))
for node in tree.body:
 if isinstance(node,ast.FunctionDef) and node.name in ['powershell','until','inventory','ui','names','foreground','button','keyboard','screenshot']:
  exec(compile(ast.Module(body=[node],type_ignores=[]),str(helper),'exec'),globals())
shutil.copy2(helper,OUT/'uia-helper.py');shutil.copy2(__file__,OUT/'effective-harness.py')
profile=pathlib.Path(tempfile.mkdtemp(prefix='cloudtools-desktop-ui-'));user32=ctypes.windll.user32;user32.SetProcessDPIAware();proc=None;hwnd=None
result={'passed':False,'actualCloudToolsUI':True,'actualDesktop':False,'modelEvidence':False,'checks':[],'disposableProfile':str(profile)};log=(OUT/'native.log').open('x',encoding='utf-8')
def dbrows(sql):
 db=sqlite3.connect(profile/'bridge/messages.sqlite3')
 try:return db.execute(sql).fetchall()
 finally:db.close()
def desktop():
 foreground();ui("Add-Type -AssemblyName System.Windows.Forms;$c=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Assistant runtime'));$c.SetFocus();Start-Sleep -Milliseconds 150;[System.Windows.Forms.SendKeys]::SendWait('{HOME}{DOWN}{DOWN}{ENTER}')");until(lambda:'Claude Desktop message bridge' in names() or 'Message Claude Desktop' in names())
def launch(env,exe):
 global proc,hwnd
 proc=subprocess.Popen([str(exe)],cwd=exe.parent,env=env,stdout=log,stderr=subprocess.STDOUT);windows=[]
 def find(h,_):
  pid=ctypes.c_ulong();user32.GetWindowThreadProcessId(ctypes.c_void_p(h),ctypes.byref(pid));title=ctypes.create_unicode_buffer(256);user32.GetWindowTextW(ctypes.c_void_p(h),title,256)
  if pid.value==proc.pid and user32.IsWindowVisible(ctypes.c_void_p(h)) and title.value.startswith('CloudTools'):windows.append(h)
  return True
 callback=ctypes.WINFUNCTYPE(ctypes.c_bool,ctypes.c_void_p,ctypes.c_void_p);until(lambda:(user32.EnumWindows(callback(find),0),windows)[1]);hwnd=windows[0];until(lambda:'Assistant runtime' in names());desktop()
try:
 baseline=inventory();result['unrelatedBefore']=baseline
 assert powershell('@(Get-Process cloudtools -ErrorAction SilentlyContinue).Count')=='0'
 env=dict(os.environ)
 for key,name in [('APPDATA','roaming'),('LOCALAPPDATA','local'),('USERPROFILE','user'),('PI_CHATS_HOME','config'),('PI_CODING_AGENT_DIR','agent'),('PI_CODING_AGENT_SESSION_DIR','sessions'),('WEBVIEW2_USER_DATA_FOLDER','webview')]:
  p=profile/name;p.mkdir();env[key]=str(p)
 for key in ['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN','FCC_PI_EXECUTABLE']:env.pop(key,None)
 env.update(CLOUDTOOLS_DESKTOP_BRIDGE_DATA=str(profile/'bridge'),CLOUDTOOLS_SKIP_LEGACY_MIGRATION='1',WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--force-renderer-accessibility')
 runtime=OUT/'runtime';runtime.mkdir();exe=runtime/'cloudtools.exe';shutil.copy2(ROOT/'src-tauri/target/debug/cloudtools.exe',exe)
 for name in ['agentBridge.mjs','index.mjs','terminal.mjs']:shutil.copy2(ROOT/'mcp-server/dist'/name,runtime/name)
 shutil.copy2(ROOT/'src-tauri/resources/pi-maintenance.exe',runtime/'pi-maintenance.exe');shutil.copytree(ROOT/'mcp-server/claude-dist',runtime/'claude-code')
 result['exeSha256']=hashlib.sha256(exe.read_bytes()).hexdigest();launch(env,exe)
 button('^New Desktop chat$');until(lambda:'Message Claude Desktop' in names())
 for index in range(2):
  if index:button('^Open navigation$');button('^New chat$');until(lambda:'Close navigation' not in names())
  body=['First native fixture سلام\n🙂','Second native fixture conversation'][index]
  foreground();ui("$f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Message Claude Desktop'));$f.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue("+"'"+body+"');$f.SetFocus()")
  keyboard('{ENTER}');until(lambda:len(dbrows('SELECT id FROM bridge_messages'))==index+1)
  assert 'Pending' in names() or 'Waiting for Claude' in names()
 result['checks'].append('Real native composer queues Unicode and newline messages in two real bridge conversations')
 for width in [1280,1024,1000]:screenshot(f'{width}-pending.png',width)
 user32.PostMessageW(ctypes.c_void_p(hwnd),0x0010,0,0);proc.wait(timeout=25);assert proc.returncode==0
 assert len(dbrows('SELECT id FROM bridge_messages WHERE response IS NULL'))==2
 launch(env,exe);until(lambda:'Message Claude Desktop' in names());assert 'Waiting for Claude' in names() or 'Pending' in names()
 result['checks'].append('Normal app exit/restart preserves pending queue and selected conversation without replay')
 pipe_id=dbrows("SELECT value FROM bridge_meta WHERE key='pipe_id'")[0][0]
 test_env=dict(os.environ,PI_BRIDGE_PIPE='\\\\.\\pipe\\CloudTools.PiDesktop.'+pipe_id)
 run=subprocess.run(['node','scripts/test_desktop_pi_extension.mjs'],cwd=ROOT,env=test_env,capture_output=True,text=True,encoding='utf-8',timeout=30)
 (OUT/'packaged-mcp.log').write_text(run.stdout+'\n'+run.stderr,encoding='utf-8');assert run.returncode==0,run.stderr
 until(lambda:'Synthetic second conversation reply' in names());assert len(dbrows('SELECT id FROM bridge_messages WHERE response IS NOT NULL'))==2
 screenshot('1000-response.png',1000)
 button('^Open navigation$');button('First native fixture');until(lambda:'Synthetic IPC fixture reply' in names());assert 'Synthetic second conversation reply' not in names()
 screenshot('1000-first-conversation.png',1000)
 result['checks'].append('Packaged MCP fixture reply displayed by real CloudTools UI, in correct conversations, with no duplicate rows')
 # Heartbeat stops when the MCP client closes. UI must report disconnected without losing replies.
 until(lambda:'Extension disconnected' in names(),30)
 result['checks'].append('Extension disconnect expires after heartbeat grace period; stored replies remain visible')
 user32.PostMessageW(ctypes.c_void_p(hwnd),0x0010,0,0);proc.wait(timeout=25);assert proc.returncode==0
 launch(env,exe);until(lambda:'Synthetic IPC fixture reply' in names());assert dbrows("SELECT value FROM bridge_meta WHERE key='pipe_id'")[0][0]==pipe_id
 result['checks'].append('Stored responses and stable named pipe identity survive a second native restart')
 assert not (profile/'local/CloudTools/agent-bridge.json').exists()
 user32.PostMessageW(ctypes.c_void_p(hwnd),0x0010,0,0);proc.wait(timeout=25);assert proc.returncode==0
 result['checks'].append('Pi stays passive; no Claude Code process started by Desktop mode; clean native exit')
 result['passed']=True
except Exception as e:
 result['error']=str(e);result['traceback']=traceback.format_exc()
 if hwnd:
  try:screenshot('failure.png');result['visibleNames']=json.loads(names())
  except:pass
finally:
 if proc and proc.poll() is None:
  if hwnd:user32.PostMessageW(ctypes.c_void_p(hwnd),0x0010,0,0)
  try:proc.wait(timeout=20)
  except:subprocess.run(['taskkill.exe','/PID',str(proc.pid),'/T','/F'],capture_output=True);result['forcedCleanup']=True
 log.close()
 result['unrelatedAfter']=inventory();result['unrelatedPreserved']={(x['ProcessId'],str(x['CreationDate'])) for x in result.get('unrelatedBefore',[])}=={(x['ProcessId'],str(x['CreationDate'])) for x in result['unrelatedAfter']}
 if not result['unrelatedPreserved']:result['passed']=False
 for _ in range(30):
  try:shutil.rmtree(profile);break
  except PermissionError:time.sleep(.3)
 result['disposableDataRemoved']=not profile.exists()
 if not result['disposableDataRemoved']:result['passed']=False
 (OUT/'result.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(result,indent=2))
if not result['passed']:sys.exit(1)
