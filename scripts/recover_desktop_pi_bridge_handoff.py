"""Recover the owned manual handoff after selector timing failure; no Desktop automation."""
import ast,base64,ctypes,ctypes.wintypes,json,pathlib,sqlite3,subprocess,time,uuid,hashlib
from types import SimpleNamespace
from PIL import ImageGrab
ROOT=pathlib.Path(__file__).resolve().parents[1];OUT=ROOT/'.build/claude-desktop-pi-bridge/desktop-manual-attempt-1'
record=json.loads((OUT/'launch.json').read_text());profile=pathlib.Path(record['profile'])
for source,functions in [('scripts/test_pi_chats_redesign_uia.py',['powershell','until','inventory','ui','names','foreground','button','keyboard','screenshot'])]:
 tree=ast.parse((ROOT/source).read_text(encoding='utf-8'))
 for node in tree.body:
  if isinstance(node,ast.FunctionDef) and node.name in functions:exec(compile(ast.Module(body=[node],type_ignores=[]),source,'exec'),globals())
owned=json.loads(powershell("ConvertTo-Json -InputObject @(Get-CimInstance Win32_Process | Where-Object {$_.Name -eq 'cloudtools.exe'} | Select-Object ProcessId,CreationDate,ExecutablePath) -Compress"));assert len(owned)==1 and owned[0]['ExecutablePath']==str(OUT/'runtime/cloudtools.exe')
proc=SimpleNamespace(pid=owned[0]['ProcessId']);user32=ctypes.windll.user32;user32.SetProcessDPIAware();hwnd=None;windows=[]
def find(h,_):
 pid=ctypes.c_ulong();user32.GetWindowThreadProcessId(ctypes.c_void_p(h),ctypes.byref(pid));r=ctypes.wintypes.RECT();user32.GetWindowRect(ctypes.c_void_p(h),ctypes.byref(r))
 if pid.value==proc.pid and user32.IsWindowVisible(ctypes.c_void_p(h)) and r.right-r.left>=900:windows.append(h)
 return True
callback=ctypes.WINFUNCTYPE(ctypes.c_bool,ctypes.c_void_p,ctypes.c_void_p);user32.EnumWindows(callback(find),0);assert len(windows)==1;hwnd=windows[0]
(OUT/'cloudtools-recovery-names.json').write_text(names(),encoding='utf-8')
print(names())
# Native selector may not commit a synthetic END key. Use observed native control click.
foreground();raw=ui("$c=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Assistant runtime'));$r=$c.Current.BoundingRectangle;ConvertTo-Json @{x=$r.X+$r.Width/2;y=$r.Y+$r.Height/2} -Compress")
t=json.loads(raw);foreground();user32.SetCursorPos(round(t['x']),round(t['y']));user32.mouse_event(2,0,0,0,0);time.sleep(.1);user32.mouse_event(4,0,0,0,0);time.sleep(.3);keyboard('{HOME}{DOWN}{DOWN}{ENTER}')
until(lambda:'Claude Desktop message bridge' in names());button('^New Desktop chat$');until(lambda:'Message Claude Desktop' in names())
marker='DESKTOP-BRIDGE-OK-'+uuid.uuid4().hex[:12];body=f'Bridge acceptance test. Please respond with {marker}, then one short sentence in Persian. Return your actual response to this originating Pi conversation using send_reply_to_pi with the original IDs.'
foreground();ui("$f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Message Claude Desktop'));$f.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('"+body+"');$f.SetFocus()")
keyboard('{ENTER}')
def rows(sql):
 db=sqlite3.connect(profile/'bridge/messages.sqlite3')
 try:return db.execute(sql).fetchall()
 finally:db.close()
until(lambda:rows('SELECT id FROM bridge_messages'));pipe_id=rows("SELECT value FROM bridge_meta WHERE key='pipe_id'")[0][0]
record.update(appPid=proc.pid,appCreationDate=owned[0]['CreationDate'],windowHandle=hwnd,pipeName='\\\\.\\pipe\\CloudTools.PiDesktop.'+pipe_id,queuedMessages=rows('SELECT id,conversation_id FROM bridge_messages'),expectedMarker=marker,exeSha256=hashlib.sha256((OUT/'runtime/cloudtools.exe').read_bytes()).hexdigest(),state='Waiting for user-operated Claude Desktop extension installation and retrieval; no synthetic reply submitted')
screenshot('cloudtools-pending.png',1280)
(OUT/'handoff.json').write_text(json.dumps(record,indent=2),encoding='utf-8');print(json.dumps(record,indent=2))
