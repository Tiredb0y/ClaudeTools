"""Native auth-blocked Claude UI acceptance; no fabricated model messages or credentials."""
import ctypes,ctypes.wintypes,hashlib,json,os,pathlib,shutil,subprocess,sys,tempfile,time,uuid
from PIL import ImageGrab
from capture_desktop import powershell
ROOT=pathlib.Path(__file__).resolve().parents[1]
OUT=ROOT/'.build/claude-code-integration'/sys.argv[1]
SOURCE=pathlib.Path(sys.argv[2]).resolve()
OUT.mkdir(parents=True,exist_ok=False)
result={'passed':False,'authenticatedModelAcceptance':False,'modelStatus':'BLOCKED: authorized isolated authentication unavailable','checks':[]}
profile=pathlib.Path(tempfile.mkdtemp(prefix='cloudtools-claude-native-'))
user32=ctypes.windll.user32;proc=None;hwnd=None
log=(OUT/'native.log').open('x',encoding='utf8')
def until(predicate,seconds=35):
 deadline=time.monotonic()+seconds
 while time.monotonic()<deadline:
  value=predicate()
  if value:return value
  time.sleep(.25)
 raise TimeoutError('Native Claude integration observation')
def inventory():
 return json.loads(powershell("ConvertTo-Json -InputObject @(Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('cloudtools.exe','node.exe','claude.exe') } | Select-Object ProcessId,ParentProcessId,CreationDate) -Compress"))
try:
 assert powershell("@(Get-Process cloudtools -ErrorAction SilentlyContinue).Count")=='0','Existing cloudtools process; native automation deferred'
 baseline=inventory();result['unrelatedProcessesBefore']=baseline
 env=dict(os.environ)
 assert not any(env.get(k) for k in ['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN']),'Unexpected existing authentication; do not probe it'
 for key,name in [('APPDATA','roaming'),('LOCALAPPDATA','local'),('USERPROFILE','user'),('PI_CHATS_HOME','config'),('PI_CODING_AGENT_DIR','agent'),('PI_CODING_AGENT_SESSION_DIR','sessions'),('WEBVIEW2_USER_DATA_FOLDER','webview')]:
  location=profile/name;location.mkdir();env[key]=str(location)
 for key in ['FCC_PI_EXECUTABLE','PI_SESSION_FILE','PI_SESSION_ID']:env.pop(key,None)
 env.update(WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--force-renderer-accessibility',CLOUDTOOLS_SKIP_LEGACY_MIGRATION='1',CLOUDTOOLS_CLAUDE_CODE=str(ROOT/'.build/claude-code-prototype/runtime/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe'))
 data=profile/'claude';data.mkdir();env['CLOUDTOOLS_CLAUDE_DATA']=str(data)
 conversations=[]
 for number in [1,2]:
  workspace=profile/f'workspace {number} سلام';workspace.mkdir()
  conversations.append({'id':str(uuid.uuid4()),'workspace':str(workspace),'title':f'Empty Claude conversation {number}','status':'ready','messages':[],'deltas':0})
 (data/'conversations.json').write_text(json.dumps({'version':1,'selected':conversations[0]['id'],'sessions':conversations}))
 runtime=OUT/'runtime';runtime.mkdir();exe=runtime/'cloudtools.exe';shutil.copy2(SOURCE,exe)
 for name in ['agentBridge.mjs','index.mjs','terminal.mjs']:shutil.copy2(ROOT/'mcp-server/dist'/name,runtime/name)
 shutil.copy2(ROOT/'src-tauri/resources/pi-maintenance.exe',runtime/'pi-maintenance.exe')
 (runtime/'claude-code').mkdir()
 for name in ['claudeCodeHost.mjs','claudeCodeMcpProxy.mjs','index.mjs']:shutil.copy2(ROOT/'mcp-server/claude-dist'/name,runtime/'claude-code'/name)
 result['executableSha256']=hashlib.sha256(exe.read_bytes()).hexdigest()
 proc=subprocess.Popen([str(exe)],cwd=runtime,env=env,stdout=log,stderr=subprocess.STDOUT)
 windows=[];callback=ctypes.WINFUNCTYPE(ctypes.c_bool,ctypes.c_void_p,ctypes.c_void_p)
 def find(handle,_):
  pid=ctypes.c_ulong();user32.GetWindowThreadProcessId(ctypes.c_void_p(handle),ctypes.byref(pid))
  if pid.value==proc.pid and user32.IsWindowVisible(ctypes.c_void_p(handle)):windows.append(handle)
  return True
 until(lambda:(user32.EnumWindows(callback(find),0),windows)[1]);hwnd=windows[0]
 def ui(code):return powershell('Add-Type -AssemblyName UIAutomationClient\n$w=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]'+str(hwnd)+')\n'+code)
 def names():return ui('ConvertTo-Json -InputObject @($w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }) -Compress')
 def button(pattern):return until(lambda:ui("$b=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)) | Where-Object { $_.Current.Name -match '"+pattern+"' } | Select-Object -First 1\nif($b -and $b.Current.IsEnabled){$b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke();'invoked'}"))
 def keyboard(keys):
  user32.SetForegroundWindow(ctypes.c_void_p(hwnd));powershell("Add-Type -AssemblyName System.Windows.Forms;[System.Windows.Forms.SendKeys]::SendWait('"+keys+"')")
 def choose(code):
  ui("$c=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Assistant runtime'));$c.SetFocus()")
  keyboard('{HOME}{DOWN}{ENTER}' if code else '{HOME}{ENTER}')
 def screenshot(name):
  user32.SetForegroundWindow(ctypes.c_void_p(hwnd));time.sleep(.3);r=ctypes.wintypes.RECT();user32.GetWindowRect(ctypes.c_void_p(hwnd),ctypes.byref(r));ImageGrab.grab(bbox=(r.left,r.top,r.right,r.bottom)).save(OUT/name)
 button('(^| )Pi Chats$');until(lambda:'Assistant runtime' in names());choose(True)
 until(lambda:'Authentication required' in names(),45);until(lambda:'2.1.337' in names())
 button('^Empty Claude conversation 2');until(lambda:'workspace 2' in names())
 result['checks'].append('Real native selector, pinned CLI version, isolated auth-required status and second conversation selection')
 ui("$f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Message Claude Code'));$f.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('UNSENT AUTH-BLOCKED DRAFT');$f.SetFocus()")
 keyboard('^{ENTER}')
 assert ui("$b=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.Name -eq 'Send' } | Select-Object -Last 1;Write-Output (-not $b.Current.IsEnabled)")=='True'
 assert all(not c['messages'] for c in json.loads((data/'conversations.json').read_text())['sessions'])
 result['checks'].append('Send remains disabled with a real draft; Ctrl+Enter does not submit or fabricate history while unauthenticated')
 for width in [1280,1024]:
  user32.MoveWindow(ctypes.c_void_p(hwnd),20,20,width,720,True);time.sleep(.4)
  bounds=json.loads(ui("$f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Message Claude Code'));$f.SetFocus();$p=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($f);while($p -and $p -ne $w){$s=$null;if($p.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern,[ref]$s) -and $s.Current.VerticallyScrollable){$s.SetScrollPercent(-1,100);break};$p=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($p)};Start-Sleep -Milliseconds 300;$r=$f.Current.BoundingRectangle;$a=$w.Current.BoundingRectangle;ConvertTo-Json @{width=$r.Width;height=$r.Height;visible=($r.Top -ge $a.Top -and $r.Bottom -le $a.Bottom -and $r.Left -ge $a.Left -and $r.Right -le $a.Right)} -Compress"))
  assert bounds['visible'] and bounds['height']>=60,bounds
  result.setdefault('composerBounds',{})[str(width)]=bounds;screenshot(f'{width}-claude-code.png')
 choose(False);until(lambda:'Assistant runtime' in names());assert not (profile/'local/CloudTools/agent-bridge.json').exists();screenshot('1024-pi.png')
 choose(True);until(lambda:'workspace 2' in names())
 assert ui("$f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Message Claude Code'));$f.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value")=='UNSENT AUTH-BLOCKED DRAFT'
 result['checks'].append('Both required window sizes show the composer; runtime switching preserves the Claude draft/selection and leaves Pi passive')
 user32.PostMessageW(ctypes.c_void_p(hwnd),0x0010,0,0);proc.wait(timeout=25);assert proc.returncode==0
 after=inventory();before_ids={(x['ProcessId'],str(x['CreationDate'])) for x in baseline};after_ids={(x['ProcessId'],str(x['CreationDate'])) for x in after}
 assert before_ids<=after_ids,'An unrelated baseline process disappeared';assert after_ids<=before_ids,'Task-owned runtime remains after normal shutdown'
 result['checks'].append('Native close exits 0, leaves no new CloudTools/Node/Claude process and preserves unrelated baseline processes')
 result['passed']=True
except Exception as error:
 result['error']=type(error).__name__+': '+str(error)
 if hwnd:
  try:screenshot('failure.png');result['failureVisibleNames']=names()
  except Exception:pass
finally:
 if proc and proc.poll() is None:
  if hwnd:user32.PostMessageW(ctypes.c_void_p(hwnd),0x0010,0,0)
  try:proc.wait(timeout=15)
  except subprocess.TimeoutExpired:subprocess.run(['taskkill.exe','/PID',str(proc.pid),'/T','/F'],capture_output=True);result['forcedCleanup']=True
 log.close()
 for attempt in range(20):
  try:shutil.rmtree(profile);break
  except PermissionError:time.sleep(.3)
 result['disposableDataRemoved']=not profile.exists()
 (OUT/'result.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
if not result['passed']:sys.exit(1)
