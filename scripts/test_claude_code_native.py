"""Native UI smoke for the actual prototype build; disposable unauthenticated profile.
Seeds empty app-owned conversations only. Does not fake model responses.
"""
import ctypes, ctypes.wintypes, hashlib, json, os, pathlib, shutil, subprocess, sys, tempfile, time, uuid
from PIL import ImageGrab
from capture_desktop import powershell
ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / '.build/claude-code-prototype/native-ui'
OUT.mkdir(parents=True, exist_ok=True)
result = {'passed': False, 'authenticatedModelTest': 'BLOCKED: no Claude Code login', 'checks': []}
user32 = ctypes.windll.user32
proc = None
profile = pathlib.Path(tempfile.mkdtemp(prefix='cloudtools-code-ui-'))
log = (OUT/'native.log').open('w', encoding='utf8')
try:
    env = dict(os.environ)
    for key, name in [('APPDATA','roaming'),('LOCALAPPDATA','local'),('USERPROFILE','user'),('PI_CHATS_HOME','config'),('PI_CODING_AGENT_DIR','agent'),('PI_CODING_AGENT_SESSION_DIR','sessions'),('WEBVIEW2_USER_DATA_FOLDER','webview')]:
        location=profile/name;location.mkdir();env[key]=str(location)
    env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']='--force-renderer-accessibility'
    env['CLOUDTOOLS_SKIP_LEGACY_MIGRATION']='1'
    env['CLOUDTOOLS_CLAUDE_CODE']=str(ROOT/'.build/claude-code-prototype/runtime/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe')
    data=profile/'prototype';data.mkdir();env['CLOUDTOOLS_CLAUDE_DATA']=str(data)
    conversations=[]
    for number in [1,2]:
        workspace=profile/f'workspace {number}';workspace.mkdir()
        conversations.append({'id':str(uuid.uuid4()),'workspace':str(workspace),'title':f'Empty prototype conversation {number}','status':'ready','messages':[],'deltas':0})
    (data/'conversations.json').write_text(json.dumps(conversations))
    runtime=profile/'runtime';runtime.mkdir();exe=runtime/'cloudtools.exe';shutil.copy2(ROOT/'src-tauri/target/debug/cloudtools.exe',exe)
    for name in ['agentBridge.mjs','index.mjs','terminal.mjs']:shutil.copy2(ROOT/'mcp-server/dist'/name,runtime/name)
    shutil.copy2(ROOT/'src-tauri/resources/pi-maintenance.exe',runtime/'pi-maintenance.exe')
    shutil.copytree(ROOT/'mcp-server/prototype-dist',runtime/'claude-prototype')
    result['executableSha256']=hashlib.sha256(exe.read_bytes()).hexdigest()
    proc=subprocess.Popen([str(exe)],cwd=runtime,env=env,stdout=log,stderr=subprocess.STDOUT)
    def until(predicate,seconds=30):
        deadline=time.monotonic()+seconds
        while time.monotonic()<deadline:
            value=predicate()
            if value:return value
            time.sleep(.3)
        raise TimeoutError('Native prototype UI observation')
    windows=[]
    callback=ctypes.WINFUNCTYPE(ctypes.c_bool,ctypes.c_void_p,ctypes.c_void_p)
    def find(hwnd,_):
        pid=ctypes.c_ulong();user32.GetWindowThreadProcessId(ctypes.c_void_p(hwnd),ctypes.byref(pid))
        if pid.value==proc.pid and user32.IsWindowVisible(ctypes.c_void_p(hwnd)):windows.append(hwnd)
        return True
    until(lambda:(user32.EnumWindows(callback(find),0),windows)[1]);hwnd=windows[0]
    def ui(code):return powershell('Add-Type -AssemblyName UIAutomationClient\n$w=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]'+str(hwnd)+')\n'+code)
    def names():return ui('ConvertTo-Json -InputObject @($w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }) -Compress')
    def button(pattern):
        return until(lambda:ui("$b=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)) | Where-Object { $_.Current.Name -match '"+pattern+"' } | Select-Object -First 1\nif($b){$b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke();'invoked'}"))
    def keyboard(keys):
        user32.SetForegroundWindow(ctypes.c_void_p(hwnd));powershell("Add-Type -AssemblyName System.Windows.Forms;[System.Windows.Forms.SendKeys]::SendWait('"+keys+"')")
    def choose_code(code):
        ui("$c=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Assistant runtime'));$c.SetFocus()")
        keyboard('{HOME}{DOWN}{ENTER}' if code else '{HOME}{ENTER}')
    def screenshot(name):
        user32.SetForegroundWindow(ctypes.c_void_p(hwnd));time.sleep(.3);bounds=ctypes.wintypes.RECT();user32.GetWindowRect(ctypes.c_void_p(hwnd),ctypes.byref(bounds));ImageGrab.grab(bbox=(bounds.left,bounds.top,bounds.right,bounds.bottom)).save(OUT/name)
    button('(^| )Pi Chats$');until(lambda:'Assistant runtime' in names());result['checks'].append('Actual native Pi Chats renders shared runtime selector')
    choose_code(True);until(lambda:'Authentication required' in names(),40)
    until(lambda:'Empty prototype conversation 1' in names());result['checks'].append('Claude Code version/auth-required and isolated conversations rendered')
    button('^Empty prototype conversation 2');until(lambda:'workspace 2' in names())
    result['checks'].append('Explicit selection of second Claude Code workspace')
    assert 'Waiting for genuine CLI output' not in names()
    disabled=ui("$b=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)) | Where-Object { $_.Current.Name -eq 'Send' } | Select-Object -Last 1;Write-Output (-not $b.Current.IsEnabled)")
    assert disabled=='True';result['checks'].append('Unauthenticated Send disabled; no fake response/transcript')
    for width,height in [(1280,720),(1024,720)]:
        user32.MoveWindow(ctypes.c_void_p(hwnd),20,20,width,height,True);time.sleep(.5);screenshot(f'{width}-claude-code.png')
    choose_code(False);until(lambda:'YOUR WORKSPACE' in names() or 'Pi Chats' in names());screenshot('1024-pi.png')
    assert not (profile/'local/CloudTools/agent-bridge.json').exists();result['checks'].append('Switch back to Pi preserves passive state without starting Bridge/Pi')
    choose_code(True);until(lambda:'Empty prototype conversation 2' in names());result['checks'].append('Switch to Claude Code retains selected conversation and independent history')
    user32.PostMessageW(ctypes.c_void_p(hwnd),0x0010,0,0);proc.wait(timeout=20);assert proc.returncode==0
    result['checks'].append('Normal native window close exits 0')
    result['passed']=True
except Exception as error:
    result['error']=type(error).__name__+': '+str(error)
finally:
    if proc and proc.poll() is None:
        user32.PostMessageW(ctypes.c_void_p(hwnd) if 'hwnd' in locals() else 0,0x0010,0,0)
        try:proc.wait(timeout=15)
        except subprocess.TimeoutExpired:subprocess.run(['taskkill.exe','/PID',str(proc.pid),'/T','/F'],capture_output=True);result['forcedCleanup']=True
    log.close()
    for attempt in range(15):
        try:shutil.rmtree(profile);break
        except PermissionError:time.sleep(.3)
    result['disposableDataRemoved']=not profile.exists()
    (OUT/'result.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
if not result['passed']:sys.exit(1)
