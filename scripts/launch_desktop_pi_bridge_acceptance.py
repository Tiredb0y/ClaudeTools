"""Open isolated CloudTools bridge acceptance; never automate Claude Desktop or authentication.
Leaves this owned app/profile open for user-operated Desktop extension installation/tool calls.
"""
import ast,base64,ctypes,ctypes.wintypes,hashlib,json,os,pathlib,shutil,sqlite3,subprocess,sys,time,uuid
from PIL import ImageGrab
ROOT=pathlib.Path(__file__).resolve().parents[1]
OUT=ROOT/'.build/claude-desktop-pi-bridge'/sys.argv[1];OUT.mkdir(exist_ok=False)
for source,functions in [('scripts/test_pi_chats_redesign_uia.py',['powershell','until','inventory','ui','names','foreground','button','keyboard','screenshot']),('scripts/test_desktop_pi_bridge_uia.py',['desktop','launch'])]:
 tree=ast.parse((ROOT/source).read_text(encoding='utf-8'))
 for node in tree.body:
  if isinstance(node,ast.FunctionDef) and node.name in functions:exec(compile(ast.Module(body=[node],type_ignores=[]),source,'exec'),globals())
assert powershell('@(Get-Process cloudtools -ErrorAction SilentlyContinue).Count')=='0','Inspect the existing app before starting another acceptance instance'
profile=pathlib.Path(os.environ['LOCALAPPDATA'])/'CloudToolsAcceptance'/('desktop-bridge-'+str(uuid.uuid4()));profile.mkdir(parents=True)
env=dict(os.environ)
for key,name in [('APPDATA','roaming'),('LOCALAPPDATA','local'),('USERPROFILE','user'),('PI_CHATS_HOME','config'),('PI_CODING_AGENT_DIR','agent'),('PI_CODING_AGENT_SESSION_DIR','sessions'),('WEBVIEW2_USER_DATA_FOLDER','webview')]:
 p=profile/name;p.mkdir();env[key]=str(p)
for key in ['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN','FCC_PI_EXECUTABLE','PI_SESSION_FILE','PI_SESSION_ID']:env.pop(key,None)
env.update(CLOUDTOOLS_DESKTOP_BRIDGE_DATA=str(profile/'bridge'),CLOUDTOOLS_SKIP_LEGACY_MIGRATION='1',WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--force-renderer-accessibility')
runtime=OUT/'runtime';runtime.mkdir();exe=runtime/'cloudtools.exe';shutil.copy2(ROOT/'src-tauri/target/debug/cloudtools.exe',exe)
for name in ['agentBridge.mjs','index.mjs','terminal.mjs']:shutil.copy2(ROOT/'mcp-server/dist'/name,runtime/name)
shutil.copy2(ROOT/'src-tauri/resources/pi-maintenance.exe',runtime/'pi-maintenance.exe');shutil.copytree(ROOT/'mcp-server/claude-dist',runtime/'claude-code')
log=(OUT/'native.log').open('x',encoding='utf-8');user32=ctypes.windll.user32;user32.SetProcessDPIAware();proc=None;hwnd=None
record={'profile':str(profile),'unrelatedBefore':inventory(),'actualDesktop':False,'modelEvidence':False,'authenticationAccessed':False,'state':'Preparing CloudTools only'}
try:
 launch(env,exe);button('^New Desktop chat$');until(lambda:'Message Claude Desktop' in names())
 marker='DESKTOP-BRIDGE-OK-'+uuid.uuid4().hex[:12]
 body=f'Bridge acceptance test. Please respond with {marker}, then one short sentence in Persian. Return your actual response to this originating Pi conversation using send_reply_to_pi with the original IDs.'
 foreground();ui("$f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Message Claude Desktop'));$f.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('"+body+"');$f.SetFocus()")
 keyboard('{ENTER}')
 def rows(sql):
  db=sqlite3.connect(profile/'bridge/messages.sqlite3')
  try:return db.execute(sql).fetchall()
  finally:db.close()
 until(lambda:rows('SELECT id FROM bridge_messages'))
 pipe_id=rows("SELECT value FROM bridge_meta WHERE key='pipe_id'")[0][0]
 record.update(appPid=proc.pid,windowHandle=hwnd,pipeName='\\\\.\\pipe\\CloudTools.PiDesktop.'+pipe_id,queuedMessages=rows('SELECT id,conversation_id FROM bridge_messages'),expectedMarker=marker,exeSha256=hashlib.sha256(exe.read_bytes()).hexdigest(),state='Waiting for user-operated Claude Desktop extension installation and retrieval; no synthetic reply submitted')
 screenshot('cloudtools-pending.png',1280)
finally:
 (OUT/'launch.json').write_text(json.dumps(record,indent=2),encoding='utf-8');log.close()
print(json.dumps(record,indent=2))
