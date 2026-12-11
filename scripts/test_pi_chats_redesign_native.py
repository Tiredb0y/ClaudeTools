"""Actual native UI, isolated profiles, real official CLI auth-required path. No fabricated messages."""
import ctypes,ctypes.wintypes,hashlib,json,os,pathlib,shutil,subprocess,sys,tempfile,time,traceback
from PIL import ImageGrab
from capture_desktop import powershell
from ui_redesign_cdp import Browser
ROOT=pathlib.Path(__file__).resolve().parents[1]
OUT=ROOT/'.build/pi-chats-ui-redesign'/sys.argv[1];OUT.mkdir(exist_ok=False)
SOURCE=pathlib.Path(sys.argv[2]).resolve();BEFORE='--before' in sys.argv
profile=pathlib.Path(tempfile.mkdtemp(prefix='cloudtools-ui-redesign-'));result={'passed':False,'checks':[],'providerAcceptance':False,'mode':'before' if BEFORE else 'after'}
user32=ctypes.windll.user32;proc=None;hwnd=None;browser=None
log=(OUT/'native.log').open('x',encoding='utf8')
def inventory():return json.loads(powershell("ConvertTo-Json -InputObject @(Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('cloudtools.exe','node.exe','claude.exe') } | Select-Object ProcessId,CreationDate) -Compress"))
def until(fn,seconds=40):
 end=time.monotonic()+seconds
 while time.monotonic()<end:
  value=fn()
  if value:return value
  time.sleep(.25)
 raise TimeoutError('Native observation')
def screenshot(name,width):
 user32.MoveWindow(ctypes.c_void_p(hwnd),20,20,width,720,True);user32.SetForegroundWindow(ctypes.c_void_p(hwnd));time.sleep(.5)
 rect=ctypes.wintypes.RECT();user32.GetWindowRect(ctypes.c_void_p(hwnd),ctypes.byref(rect));ImageGrab.grab(bbox=(rect.left,rect.top,rect.right,rect.bottom)).save(OUT/name)
def choose_runtime(claude):
 browser.js("document.querySelector('.assistant-runtime-toolbar select').focus()")
 browser.key('Home');
 if claude:browser.key('ArrowDown')
 browser.key('Enter');browser.wait("!!document.querySelector('.claude-code-chats')" if claude else "!document.querySelector('.assistant-chats > div:not([hidden]) .claude-code-chats')")
def create_claude(workspace):
 browser.click('.chat-library-actions .btn-primary')
 # Exercise the actual native workspace picker, then let the existing action create the store entry.
 time.sleep(.8)
 powershell("Add-Type -AssemblyName System.Windows.Forms;[System.Windows.Forms.SendKeys]::SendWait('%d');[System.Windows.Forms.SendKeys]::SendWait('"+str(workspace).replace("'","''")+"');[System.Windows.Forms.SendKeys]::SendWait('{ENTER}');Start-Sleep -Milliseconds 400;[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')")
 browser.wait("!!document.querySelector('.claude-code-chats textarea')",35)
 browser.wait("document.querySelector('#chat-navigation').hidden")
try:
 assert powershell('@(Get-Process cloudtools -ErrorAction SilentlyContinue).Count')=='0','Existing app'
 baseline=inventory();env=dict(os.environ)
 for key,name in [('APPDATA','roaming'),('LOCALAPPDATA','local'),('USERPROFILE','user'),('PI_CHATS_HOME','config'),('PI_CODING_AGENT_DIR','agent'),('PI_CODING_AGENT_SESSION_DIR','sessions'),('WEBVIEW2_USER_DATA_FOLDER','webview')]:
  p=profile/name;p.mkdir();env[key]=str(p)
 for key in ['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN','FCC_PI_EXECUTABLE','PI_SESSION_FILE','PI_SESSION_ID']:env.pop(key,None)
 env.update(WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--force-renderer-accessibility --remote-debugging-port=9338',CLOUDTOOLS_SKIP_LEGACY_MIGRATION='1',CLOUDTOOLS_CLAUDE_CODE=str(ROOT/'.build/claude-code-prototype/runtime/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe'),CLOUDTOOLS_CLAUDE_DATA=str(profile/'claude'))
 runtime=OUT/'runtime';runtime.mkdir();shutil.copy2(SOURCE,runtime/'cloudtools.exe')
 for name in ['agentBridge.mjs','index.mjs','terminal.mjs']:shutil.copy2(ROOT/'mcp-server/dist'/name,runtime/name)
 shutil.copy2(ROOT/'src-tauri/resources/pi-maintenance.exe',runtime/'pi-maintenance.exe');shutil.copytree(ROOT/'mcp-server/claude-dist',runtime/'claude-code')
 result['executableSha256']=hashlib.sha256((runtime/'cloudtools.exe').read_bytes()).hexdigest()
 proc=subprocess.Popen([str(runtime/'cloudtools.exe')],cwd=runtime,env=env,stdout=log,stderr=subprocess.STDOUT)
 windows=[];callback=ctypes.WINFUNCTYPE(ctypes.c_bool,ctypes.c_void_p,ctypes.c_void_p)
 def find(handle,_):
  pid=ctypes.c_ulong();user32.GetWindowThreadProcessId(ctypes.c_void_p(handle),ctypes.byref(pid))
  if pid.value==proc.pid and user32.IsWindowVisible(ctypes.c_void_p(handle)):windows.append(handle)
  return True
 until(lambda:(user32.EnumWindows(callback(find),0),windows)[1]);hwnd=windows[0]
 browser=Browser(9338);browser.wait("!!document.querySelector('.assistant-runtime-toolbar select')")
 if BEFORE:
  for width in [1280,1024]:screenshot(f'{width}-pi.png',width)
  choose_runtime(True);browser.wait("document.body.innerText.includes('Authentication required')",45)
  for width in [1280,1024]:screenshot(f'{width}-claude.png',width)
  result['checks'].append('Fresh before captures: actual Pi and official unauthenticated Claude, both requested sizes')
 else:
  assert browser.js("document.querySelector('#chat-navigation').hidden")
  result['checks'].append('Drawer closed on initial chat entry')
  for width in [1280,1024,1000]:
   screenshot(f'{width}-pi.png',width)
   assert browser.js('document.documentElement.scrollWidth <= innerWidth')
   browser.click('[aria-label="Open navigation"]');browser.wait("!document.querySelector('#chat-navigation').hidden")
   assert browser.js("document.querySelector('#chat-navigation').contains(document.activeElement)")
   browser.key('Tab',8)
   assert browser.js("document.querySelector('#chat-navigation').contains(document.activeElement)")
   screenshot(f'{width}-pi-drawer.png',width)
   browser.key('Escape');browser.wait("document.querySelector('#chat-navigation').hidden")
   assert browser.js("document.activeElement.getAttribute('aria-label')==='Open navigation'")
   browser.click('[aria-label="Open navigation"]');browser.click('.chat-drawer-backdrop');browser.wait("document.querySelector('#chat-navigation').hidden")
  result['checks'].append('1280/1024/1000: full-width Pi, no document overflow, drawer open, focus trap, Escape/outside close, focus return')
  choose_runtime(True);browser.wait("document.body.innerText.includes('Authentication required')",45)
  workspace=profile/'workspace';workspace.mkdir()
  browser.click('[aria-label="Open navigation"]');create_claude(workspace)
  browser.text('[aria-label="Message Claude Code"]','سلام — a real unsent draft\nEnglish and فارسی ۱۲۳')
  browser.key('Enter');browser.key('Enter',2)
  assert browser.js("document.querySelector('[aria-label=Send]').disabled")
  assert not json.loads((profile/'claude/conversations.json').read_text())['sessions'][0]['messages']
  result['checks'].append('New Claude chat through actual native workspace dialog; unauthenticated Enter/Ctrl+Enter cannot send or invent history')
  for width in [1280,1024,1000]:
   screenshot(f'{width}-claude.png',width)
   geometry=browser.js("(()=>{let t=document.querySelector('textarea').getBoundingClientRect(),h=document.querySelector('.assistant-runtime-toolbar').getBoundingClientRect();return {visible:t.top>=h.bottom&&t.bottom<=innerHeight&&t.left>=0&&t.right<=innerWidth,height:t.height,overflow:document.documentElement.scrollWidth>innerWidth};})()")
   assert geometry['visible'] and not geometry['overflow'],geometry
   result.setdefault('composerGeometry',{})[str(width)]=geometry
  browser.text('textarea','first line');browser.key('Enter',8)
  until(lambda:browser.js("document.querySelector('textarea').value.includes('\\n')"))
  browser.text('textarea',('سلام Unicode and English long draft\n'*30))
  assert browser.js("document.querySelector('textarea').getBoundingClientRect().height<=180")
  screenshot('1000-long-draft.png',1000)
  preserved=browser.js('document.querySelector("textarea").value')
  choose_runtime(False);assert not (profile/'local/CloudTools/agent-bridge.json').exists();choose_runtime(True)
  assert browser.js('document.querySelector("textarea").value')==preserved
  browser.click('[aria-label="Open navigation"]');screenshot('1000-claude-drawer.png',1000)
  browser.click('.chat-icon-button[aria-label="Close navigation"]');browser.wait("document.querySelector('#chat-navigation').hidden")
  result['checks'].append('Composer Unicode/Shift+Enter/autogrowth; Pi/Claude switching retains draft and leaves Pi passive; drawer explicit close')
  # Real creation/select through supported runtime calls, without adding any messages or fake provider output.
  other=profile/'workspace-two';other.mkdir()
  browser.js("window.__TAURI_INTERNALS__.invoke('claude_code_request',{action:'create',input:{workspace:"+json.dumps(str(other))+"}})")
  browser.wait("document.querySelector('.pi-chat-title code').textContent.includes('workspace-two')")
  browser.click('[aria-label="Open navigation"]');browser.wait("document.querySelectorAll('.pi-chat-row').length===2")
  browser.click('.pi-chat-row:last-child');browser.wait("document.querySelector('#chat-navigation').hidden")
  store=json.loads((profile/'claude/conversations.json').read_text());assert len(store['sessions'])==2 and all(not s['messages'] for s in store['sessions'])
  result['checks'].append('Two genuine app-created Claude conversations; UI history selection closes drawer; store remains independent and empty')
  assert browser.js("!document.querySelector('.pi-chats-page').closest('[hidden]')")
 if browser:browser.close();browser=None
 user32.PostMessageW(ctypes.c_void_p(hwnd),0x0010,0,0);proc.wait(timeout=25);assert proc.returncode==0
 if not BEFORE:
  after=inventory();assert {(x['ProcessId'],str(x['CreationDate'])) for x in baseline}=={(x['ProcessId'],str(x['CreationDate'])) for x in after}
 result['checks'].append('Normal app exit0 and owned-process cleanup');result['passed']=True
except Exception as e:
 result['error']=str(e);result['traceback']=traceback.format_exc()
 if hwnd:
  try:screenshot('failure.png',1024)
  except Exception:pass
finally:
 if browser:browser.close()
 if proc and proc.poll() is None:
  user32.PostMessageW(ctypes.c_void_p(hwnd),0x0010,0,0)
  try:proc.wait(timeout=20)
  except subprocess.TimeoutExpired:proc.terminate();result['forcedCleanup']=True
 log.close()
 for i in range(30):
  try:shutil.rmtree(profile);break
  except PermissionError:time.sleep(.3)
 result['disposableDataRemoved']=not profile.exists();(OUT/'result.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
if not result['passed']:sys.exit(1)
