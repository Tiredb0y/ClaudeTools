"""Native Windows UIA acceptance. Empty conversations are created through the real workspace picker."""
import ctypes,ctypes.wintypes,hashlib,json,os,pathlib,shutil,subprocess,sys,tempfile,time,traceback
from PIL import ImageGrab
import base64
# Suppress console activation during accessibility/keyboard calls.
def powershell(code):
 if 'SendWait' in code:
  guard="Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class OwnedFocus{[DllImport(\"user32.dll\")]public static extern IntPtr GetForegroundWindow();[DllImport(\"user32.dll\")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);}';function Assert-OwnedFocus{[uint32]$p=0;[void][OwnedFocus]::GetWindowThreadProcessId([OwnedFocus]::GetForegroundWindow(),[ref]$p);if($p -ne "+str(proc.pid)+"){throw 'Foreground ownership lost; no input sent'}}\n"
  code=guard+code.replace('[System.Windows.Forms.SendKeys]::SendWait','Assert-OwnedFocus;[System.Windows.Forms.SendKeys]::SendWait')
 run=subprocess.run(['powershell.exe','-NoProfile','-EncodedCommand',base64.b64encode(code.encode('utf-16le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=35,creationflags=0x08000000)
 if run.returncode:raise RuntimeError(run.stderr)
 return run.stdout.strip()
ROOT=pathlib.Path(__file__).resolve().parents[1];OUT=ROOT/'.build/pi-chats-ui-redesign'/sys.argv[1];OUT.mkdir(exist_ok=False)
SOURCE=pathlib.Path(sys.argv[2]).resolve();BEFORE='--before' in sys.argv;FLOW_ONLY='--flow-only' in sys.argv
result={'passed':False,'authenticatedModelAcceptance':False,'checks':[],'mode':'before' if BEFORE else 'after'}
shutil.copy2(__file__,OUT/'effective-harness.py')
profile=pathlib.Path(tempfile.mkdtemp(prefix='cloudtools-ui-'));user32=ctypes.windll.user32;user32.SetProcessDPIAware();proc=None;hwnd=None;log=(OUT/'native.log').open('x',encoding='utf8')
def until(fn,seconds=35):
 end=time.monotonic()+seconds
 while time.monotonic()<end:
  v=fn()
  if v:return v
  time.sleep(.2)
 raise TimeoutError('Native UIA observation')
def inventory():return json.loads(powershell("ConvertTo-Json -InputObject @(Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('cloudtools.exe','node.exe','claude.exe') } | Select-Object ProcessId,CreationDate) -Compress"))
def ui(code):return powershell('Add-Type -AssemblyName UIAutomationClient\n$w=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]'+str(hwnd)+')\n'+code)
def names():return ui('ConvertTo-Json -InputObject @($w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }) -Compress')
def foreground():
 current=user32.GetForegroundWindow();pid=ctypes.c_ulong();source_thread=user32.GetWindowThreadProcessId(ctypes.c_void_p(current),ctypes.byref(pid))
 if proc and pid.value!=proc.pid:
  own_thread=ctypes.windll.kernel32.GetCurrentThreadId();target_thread=user32.GetWindowThreadProcessId(ctypes.c_void_p(hwnd),None);attached=[]
  try:
   for thread in {source_thread,target_thread}:
    if thread!=own_thread and user32.AttachThreadInput(own_thread,thread,True):attached.append(thread)
   user32.ShowWindow(ctypes.c_void_p(hwnd),9);user32.BringWindowToTop(ctypes.c_void_p(hwnd));user32.SetForegroundWindow(ctypes.c_void_p(hwnd))
  finally:
   for thread in attached:user32.AttachThreadInput(own_thread,thread,False)
  time.sleep(.25)
 current=user32.GetForegroundWindow();user32.GetWindowThreadProcessId(ctypes.c_void_p(current),ctypes.byref(pid))
 assert proc and pid.value==proc.pid,'Owned app did not receive foreground; no input sent'
def button(pattern):
 foreground()
 raw=until(lambda:ui("$b=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)) | Where-Object { $_.Current.Name -match '"+pattern+"' -and -not $_.Current.IsOffscreen } | Select-Object -First 1;if($b -and $b.Current.IsEnabled){$r=$b.Current.BoundingRectangle;ConvertTo-Json @{x=$r.X+$r.Width/2;y=$r.Y+$r.Height/2;name=$b.Current.Name} -Compress}"))
 target=json.loads(raw);foreground();user32.SetCursorPos(round(target['x']),round(target['y']));user32.mouse_event(2,0,0,0,0);time.sleep(.08);user32.mouse_event(4,0,0,0,0);time.sleep(.35)
def keyboard(keys):
 foreground();powershell("Add-Type -AssemblyName System.Windows.Forms;[System.Windows.Forms.SendKeys]::SendWait('"+keys+"')")
def choose(code):
 foreground()
 keys='{HOME}{DOWN}{ENTER}' if code else '{HOME}{ENTER}'
 ui("Add-Type -AssemblyName System.Windows.Forms;$c=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Assistant runtime'));$c.SetFocus();Start-Sleep -Milliseconds 150;[System.Windows.Forms.SendKeys]::SendWait('"+keys+"')")
def screenshot(name,width=1024):
 user32.MoveWindow(ctypes.c_void_p(hwnd),20,20,width,700 if width==1000 else 720,True);foreground();time.sleep(.35);r=ctypes.wintypes.RECT();user32.GetWindowRect(ctypes.c_void_p(hwnd),ctypes.byref(r));ImageGrab.grab(bbox=(r.left,r.top,r.right,r.bottom)).save(OUT/name)
def create_workspace(name):
 folder=profile/name;folder.mkdir();button('^Open navigation$');button('^New chat$');time.sleep(.6)
 dialog=user32.GetLastActivePopup(ctypes.c_void_p(hwnd));controls=[]
 def observe(h,_):
  cls=ctypes.create_unicode_buffer(256);text=ctypes.create_unicode_buffer(1024);user32.GetClassNameW(ctypes.c_void_p(h),cls,256);user32.GetWindowTextW(ctypes.c_void_p(h),text,1024)
  controls.append({'handle':h,'id':user32.GetDlgCtrlID(ctypes.c_void_p(h)),'class':cls.value,'text':text.value});return True
 callback=ctypes.WINFUNCTYPE(ctypes.c_bool,ctypes.c_void_p,ctypes.c_void_p);user32.EnumChildWindows(ctypes.c_void_p(dialog),callback(observe),0)
 (OUT/(name+'-dialog-controls.json')).write_text(json.dumps(controls,indent=2))
 select=[c for c in controls if c['id']==1 and c['text']=='Select Folder'];assert len(select)==1,controls
 rect=ctypes.wintypes.RECT();user32.GetWindowRect(ctypes.c_void_p(select[0]['handle']),ctypes.byref(rect))
 label=[c for c in controls if c['id']==1090 and c['text']=='Folder:'];assert len(label)==1,controls
 field=ctypes.wintypes.RECT();user32.GetWindowRect(ctypes.c_void_p(label[0]['handle']),ctypes.byref(field));foreground()
 user32.SetCursorPos(field.right+60,(field.top+field.bottom)//2);user32.mouse_event(2,0,0,0,0);time.sleep(.08);user32.mouse_event(4,0,0,0,0)
 keyboard('^a'+str(folder));time.sleep(.2)
 foreground();user32.SetCursorPos((rect.left+rect.right)//2,(rect.top+rect.bottom)//2);user32.mouse_event(2,0,0,0,0);time.sleep(.08);user32.mouse_event(4,0,0,0,0)
 until(lambda:'Message Claude Code' in names())
 until(lambda:'Close navigation' not in names())
 return folder
try:
 assert powershell('@(Get-Process cloudtools -ErrorAction SilentlyContinue).Count')=='0'
 baseline=inventory();result['unrelatedBefore']=baseline;env=dict(os.environ)
 assert not any(env.get(k) for k in ['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN'])
 for key,name in [('APPDATA','roaming'),('LOCALAPPDATA','local'),('USERPROFILE','user'),('PI_CHATS_HOME','config'),('PI_CODING_AGENT_DIR','agent'),('PI_CODING_AGENT_SESSION_DIR','sessions'),('WEBVIEW2_USER_DATA_FOLDER','webview')]:
  p=profile/name;p.mkdir();env[key]=str(p)
 (profile/'user/Desktop').mkdir();(profile/'user/Documents').mkdir()
 for key in ['FCC_PI_EXECUTABLE','PI_SESSION_FILE','PI_SESSION_ID']:env.pop(key,None)
 env.update(WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--force-renderer-accessibility',CLOUDTOOLS_SKIP_LEGACY_MIGRATION='1',CLOUDTOOLS_CLAUDE_CODE=str(ROOT/'.build/claude-code-prototype/runtime/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe'),CLOUDTOOLS_CLAUDE_DATA=str(profile/'claude'))
 runtime=OUT/'runtime';runtime.mkdir();exe=runtime/'cloudtools.exe';shutil.copy2(SOURCE,exe)
 for name in ['agentBridge.mjs','index.mjs','terminal.mjs']:shutil.copy2(ROOT/'mcp-server/dist'/name,runtime/name)
 shutil.copy2(ROOT/'src-tauri/resources/pi-maintenance.exe',runtime/'pi-maintenance.exe');shutil.copytree(ROOT/'mcp-server/claude-dist',runtime/'claude-code')
 result['exeSha256']=hashlib.sha256(exe.read_bytes()).hexdigest();proc=subprocess.Popen([str(exe)],cwd=runtime,env=env,stdout=log,stderr=subprocess.STDOUT)
 windows=[];callback=ctypes.WINFUNCTYPE(ctypes.c_bool,ctypes.c_void_p,ctypes.c_void_p)
 def find(h,_):
  pid=ctypes.c_ulong();user32.GetWindowThreadProcessId(ctypes.c_void_p(h),ctypes.byref(pid))
  title=ctypes.create_unicode_buffer(256);user32.GetWindowTextW(ctypes.c_void_p(h),title,256)
  rect=ctypes.wintypes.RECT();user32.GetWindowRect(ctypes.c_void_p(h),ctypes.byref(rect))
  if pid.value==proc.pid and user32.IsWindowVisible(ctypes.c_void_p(h)) and title.value.startswith('CloudTools') and rect.right-rect.left>=900:windows.append(h)
  return True
 until(lambda:(user32.EnumWindows(callback(find),0),windows)[1]);hwnd=windows[0];until(lambda:'Assistant runtime' in names())
 if BEFORE:
  for width in [1280,1024]:screenshot(f'{width}-pi.png',width)
  choose(True);until(lambda:'Authentication required' in names(),45)
  for width in [1280,1024]:screenshot(f'{width}-claude.png',width)
  result['checks'].append('Fresh native before captures from the preserved production EXE, same disposable empty state and window sizes')
 else:
  assert 'Close navigation' not in names();result['checks'].append('Drawer closed initially')
  for width in ([] if FLOW_ONLY else [1280,1024,1000]):
   screenshot(f'{width}-pi.png',width);button('^Open navigation$');until(lambda:'Close navigation' in names())
   until(lambda:ui("Write-Output ([System.Windows.Automation.AutomationElement]::FocusedElement.Current.Name)")=='Close navigation',8);result.setdefault('focusOnOpen',[]).append('Close navigation')
   keyboard('+{TAB}');focused=ui("Write-Output ([System.Windows.Automation.AutomationElement]::FocusedElement.Current.Name)")
   assert focused not in ['Open navigation','Message Pi'],focused
   screenshot(f'{width}-pi-drawer.png',width);keyboard('{ESC}');until(lambda:'Close navigation' not in names())
   until(lambda:ui("Write-Output ([System.Windows.Automation.AutomationElement]::FocusedElement.Current.Name)")=='Open navigation',8)
   button('^Open navigation$');r=ctypes.wintypes.RECT();user32.GetWindowRect(ctypes.c_void_p(hwnd),ctypes.byref(r));user32.SetCursorPos(r.right-100,r.top+200);user32.mouse_event(2,0,0,0,0);user32.mouse_event(4,0,0,0,0);until(lambda:'Close navigation' not in names())
  if not FLOW_ONLY:result['checks'].append('1280/1024/1000: drawer opens, receives focus, Shift+Tab remains within drawer, Escape/outside close and return focus')
  else:
   result['scope']='Native conversation/draft/layout flow; focus/dismissal suite is separate'
   for width in [1280,1024,1000]:screenshot(f'{width}-pi.png',width)
  choose(True);until(lambda:'Authentication required' in names(),45)
  for width in [1280,1024,1000]:screenshot(f'{width}-claude-empty.png',width)
  one=create_workspace('workspace-one');two=create_workspace('workspace-two')
  button('^Open navigation$');screenshot('1000-claude-drawer.png',1000);button('workspace-one');until(lambda:'Close navigation' not in names())
  ui("Add-Type -AssemblyName System.Windows.Forms;$f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Message Claude Code'));$f.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('UNSENT سلام English ۱۲۳');$f.SetFocus();[System.Windows.Forms.SendKeys]::SendWait('{ENTER}^{ENTER}')")
  assert ui("$b=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.Name -eq 'Send' } | Select-Object -Last 1;Write-Output (-not $b.Current.IsEnabled)")=='True'
  store=json.loads((profile/'claude/conversations.json').read_text());assert len(store['sessions'])==2 and all(not s['messages'] for s in store['sessions'])
  (OUT/'empty-conversations.json').write_text(json.dumps(store,indent=2))
  result['checks'].append('Two real conversations created with native folder picker; history selection closes drawer; unauthenticated Enter/Ctrl+Enter remain disabled with no messages')
  for width in [1280,1024,1000]:
   screenshot(f'{width}-claude.png',width)
   bounds=json.loads(ui("$f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Message Claude Code'));$r=$f.Current.BoundingRectangle;$a=$w.Current.BoundingRectangle;ConvertTo-Json @{width=$r.Width;height=$r.Height;visible=($r.Top -ge $a.Top -and $r.Bottom -le $a.Bottom -and $r.Left -ge $a.Left -and $r.Right -le $a.Right)} -Compress"));assert bounds['visible'] and bounds['height']>=56,bounds;result.setdefault('composerBounds',{})[str(width)]=bounds
  ui("Add-Type -AssemblyName System.Windows.Forms;$f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Message Claude Code'));$f.SetFocus();[System.Windows.Forms.SendKeys]::SendWait('+{ENTER}')");value=json.loads(ui("$f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Message Claude Code'));ConvertTo-Json -InputObject $f.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -Compress"));assert '\n' in value
  choose(False);assert not (profile/'local/CloudTools/agent-bridge.json').exists();choose(True)
  restored=json.loads(ui("$f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Message Claude Code'));ConvertTo-Json -InputObject $f.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -Compress"));assert value==restored
  result['checks'].append('Visible composer at all sizes, Shift+Enter newline, Unicode draft retained across runtime switching; Pi remains passive')
  button('^Open navigation$');button('^Close navigation$');until(lambda:'Close navigation' not in names())
  # Existing app sections remain accessible through the drawer and retain their normal shell.
  button('^Open navigation$')
  ui("Add-Type -AssemblyName System.Windows.Forms;$s=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Workspace & settings'));$s.SetFocus();[System.Windows.Forms.SendKeys]::SendWait(' ')")
  keyboard('{TAB 5}') # Scroll Dashboard into view in the drawer's navigation section.
  button('(^| )Dashboard$');until(lambda:'CloudTools + Pi' in names());screenshot('1000-dashboard.png',1000);button('(^| )Pi Chats$');until(lambda:'Open navigation' in names());assert 'Close navigation' not in names()
  result['checks'].append('Existing dashboard/navigation remain usable; returning to chat starts with drawer closed')
 user32.PostMessageW(ctypes.c_void_p(hwnd),0x0010,0,0);proc.wait(timeout=25);assert proc.returncode==0
 after=inventory();assert {(x['ProcessId'],str(x['CreationDate'])) for x in baseline}=={(x['ProcessId'],str(x['CreationDate'])) for x in after},'Process inventory differs'
 result['checks'].append('Normal exit0; no task app/Node/Claude processes remain; unrelated processes preserved');result['passed']=True
except Exception as error:
 result['error']=str(error);result['traceback']=traceback.format_exc()
 if hwnd:
  try:screenshot('failure.png');result['failureVisibleNames']=json.loads(names())
  except Exception:pass
finally:
 if proc and proc.poll() is None:
  if hwnd:user32.PostMessageW(ctypes.c_void_p(hwnd),0x0010,0,0)
  try:proc.wait(timeout=20)
  except subprocess.TimeoutExpired:subprocess.run(['taskkill.exe','/PID',str(proc.pid),'/T','/F'],capture_output=True);result['forcedCleanup']=True
 log.close()
 for i in range(30):
  try:shutil.rmtree(profile);break
  except PermissionError:time.sleep(.3)
 result['disposableDataRemoved']=not profile.exists()
 try:
  result['unrelatedAfter']=inventory()
  result['unrelatedPreserved']={(x['ProcessId'],str(x['CreationDate'])) for x in result.get('unrelatedBefore',[])}=={(x['ProcessId'],str(x['CreationDate'])) for x in result['unrelatedAfter']}
 except Exception as error:result['inventoryError']=str(error)
 (OUT/'result.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
if not result['passed']:sys.exit(1)
