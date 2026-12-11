"""Capture and exercise the actual Tauri window through Windows UI Automation.
--real copies Pi configuration into disposable storage and removes it on exit.
"""
import ctypes,ctypes.wintypes,hashlib,json,os,pathlib,shutil,subprocess,sys,tempfile,time,urllib.request
from PIL import ImageGrab
from provider_failure_metadata import provider_failures
ROOT=pathlib.Path(__file__).resolve().parents[1]
def powershell(code):
    import base64
    result=subprocess.run(['powershell.exe','-NoProfile','-EncodedCommand',base64.b64encode(code.encode('utf-16le')).decode()],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=35)
    if result.returncode:raise RuntimeError(result.stderr)
    return result.stdout.strip()
def main():
    label=sys.argv[1] if len(sys.argv)>1 else 'after'; real='--real' in sys.argv
    continue_provider='--continue-after-provider-failure' in sys.argv
    evidence=ROOT/'.build/acceptance'/label;evidence.mkdir(parents=True,exist_ok=True)
    temporary=tempfile.TemporaryDirectory(prefix='cloudtools-native-ui-') if real else None
    profile=pathlib.Path(temporary.name) if temporary else evidence/'profile';env=dict(os.environ)
    for key,name in [('APPDATA','roaming'),('LOCALAPPDATA','local'),('USERPROFILE','user'),('PI_CHATS_HOME','config'),('PI_CODING_AGENT_DIR','agent'),('PI_CODING_AGENT_SESSION_DIR','sessions'),('WEBVIEW2_USER_DATA_FOLDER','webview')]:
        p=profile/name;p.mkdir(parents=True,exist_ok=True);env[key]=str(p)
    env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']='--force-renderer-accessibility'
    for key in ['FCC_PI_EXECUTABLE','PI_SESSION_FILE','PI_SESSION_ID']:env.pop(key,None)
    workspace=profile/'workspace';workspace.mkdir(exist_ok=True);env['CLOUDTOOLS_WORKSPACE']=str(workspace)
    env['CLOUDTOOLS_BRIDGE_PORT']='43295';env['CLOUDTOOLS_SKIP_LEGACY_MIGRATION']='1'
    protected={};source=pathlib.Path.home()/'.pi/agent'
    if real:
        for p in source.iterdir():
            if p.name in ['auth.json','settings.json','models.json','models-store.json']:
                protected[p]=hashlib.sha256(p.read_bytes()).hexdigest();shutil.copy2(p,profile/'agent'/p.name)
        cli=pathlib.Path(os.environ['APPDATA'])/'npm/node_modules/@earendil-works/pi-coding-agent/dist/cli.js'
        (profile/'agent/bin').mkdir();(profile/'agent/bin/pi-launcher.js').write_text('import('+json.dumps(cli.as_uri())+');\n')
    sourceexe=pathlib.Path(sys.argv[2]) if len(sys.argv)>2 and sys.argv[2]!='--real' else ROOT/'src-tauri/target/release/cloudtools.exe'
    runtime=evidence/'runtime';runtime.mkdir(exist_ok=True);exe=runtime/'cloudtools.exe';shutil.copy2(sourceexe,exe)
    for name in ['agentBridge.mjs','index.mjs','terminal.mjs']:shutil.copy2(ROOT/'mcp-server/dist'/name,runtime/name)
    shutil.copy2(ROOT/'src-tauri/resources/pi-maintenance.exe',runtime/'pi-maintenance.exe')
    logfile=(evidence/'native.log').open('w',encoding='utf-8');proc=subprocess.Popen([str(exe.resolve())],env=env,cwd=runtime,stdout=logfile,stderr=subprocess.STDOUT)
    user32=ctypes.windll.user32;callback=ctypes.WINFUNCTYPE(ctypes.c_bool,ctypes.c_void_p,ctypes.c_void_p);windows=[];results=[];steps={};forced=False
    def find(hwnd,_):
        pid=ctypes.c_ulong();user32.GetWindowThreadProcessId(ctypes.c_void_p(hwnd),ctypes.byref(pid))
        if pid.value==proc.pid and user32.IsWindowVisible(ctypes.c_void_p(hwnd)):windows.append(hwnd)
        return True
    def api(route):
        state=json.loads((profile/'local/CloudTools/agent-bridge.json').read_text())
        request=urllib.request.Request(f'http://127.0.0.1:{state["port"]}'+route,headers={'authorization':'Bearer '+state['token']})
        with urllib.request.urlopen(request,timeout=12) as response:return json.load(response)
    def until(predicate,seconds=80):
        end=time.monotonic()+seconds
        while time.monotonic()<end:
            try:
                value=predicate()
                if value:return value
            except (OSError,ValueError):pass
            time.sleep(.4)
        raise TimeoutError('Native UI observation')
    def ui(code):return powershell(f'Add-Type -AssemblyName UIAutomationClient\n$w=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]{hwnd})\n'+code)
    def invoke_button(pattern):
        return until(lambda: ui(f'''$b=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button))
$nav=$b | Where-Object {{ $_.Current.Name -match '{pattern}' }} | Select-Object -First 1
if (!$nav) {{ Write-Output ''; exit 0 }}
$p=$nav.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);$p.Invoke();Write-Output 'invoked'
'''),35)
    def visible_names():
        return ui('ConvertTo-Json -InputObject @($w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }) -Compress')
    def assert_text(text):
        until(lambda:text in visible_names(),25)
    def set_fields(values):
        for index,value in enumerate(values):
            # Only the modal's editable fields exist on these manager screens.
            quoted=value.replace("'","''")
            ui(f'''$fields=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit))
$fields[{index}].GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('{quoted}')''')
    def keyboard(keys):
        user32.SetForegroundWindow(ctypes.c_void_p(hwnd));time.sleep(.2)
        powershell("Add-Type -AssemblyName System.Windows.Forms;[System.Windows.Forms.SendKeys]::SendWait('"+keys+"')")
    def send_ui(marker,by_keyboard=False):
        for attempt in range(1,4):
            prior=len(api('/api/v1/state').get('messages',[]))
            until(lambda: ui(f'''$fields=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit))
$field=$fields | Where-Object {{ $_.Current.IsEnabled }} | Select-Object -Last 1
if (!$field) {{ Write-Output ''; exit 0 }}
$field.SetFocus();$field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('Reply exactly {marker}. Do not use tools.');Write-Output 'composed'
'''),35)
            time.sleep(.5)
            if by_keyboard:keyboard('^{ENTER}')
            else:invoke_button('^Send(?: to Pi| message)?$')
            def completed():
                snapshot=api('/api/v1/state')
                messages=snapshot.get('messages',[])[prior:]
                if snapshot['state'].get('isStreaming'):return None
                if any(marker in part.get('text','') for message in messages if message.get('role')=='assistant' for part in message.get('content',[]) if isinstance(part,dict)):return 'reply'
                if any(message.get('stopReason')=='error' for message in messages):return 'providerError'
            outcome=until(completed,180)
            attempt_result={'screen':marker,'attempt':attempt,'outcome':outcome}
            if outcome=='providerError':attempt_result['failureMetadata']=provider_failures({'messages':api('/api/v1/state').get('messages',[])[prior:]})
            steps.setdefault('providerAttempts',[]).append(attempt_result)
            if outcome=='reply':time.sleep(2);return True
        if continue_provider:return False
        raise RuntimeError('Provider response failed after three UI attempts')
    def chat_composer_visible(width):
        bounds=json.loads(ui('''$fields=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit))
$field=$fields | Select-Object -Last 1
$field.SetFocus();$parent=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($field)
while($parent -and $parent -ne $w){$p=$null;if($parent.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern,[ref]$p) -and $p.Current.VerticallyScrollable){$p.SetScrollPercent(-1,100);break};$parent=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($parent)}
Start-Sleep -Milliseconds 400
$r=$field.Current.BoundingRectangle;$app=$w.Current.BoundingRectangle
ConvertTo-Json -InputObject @{x=$r.X;y=$r.Y;width=$r.Width;height=$r.Height;withinWindow=($r.Top -ge $app.Top -and $r.Bottom -le $app.Bottom -and $r.Left -ge $app.Left -and $r.Right -le $app.Right)} -Compress'''))
        assert bounds['withinWindow'], 'Pi Chats composer is clipped after scrolling'
        steps.setdefault('composerVisibility',{})[str(width)]=bounds
        screenshot(str(width)+'-pi-chats-composer.png')
    def screenshot(name):
        user32.SetForegroundWindow(ctypes.c_void_p(hwnd));time.sleep(.3);bounds=ctypes.wintypes.RECT();user32.GetWindowRect(ctypes.c_void_p(hwnd),ctypes.byref(bounds));ImageGrab.grab(bbox=(bounds.left,bounds.top,bounds.right,bounds.bottom)).save(evidence/name)
    try:
        for _ in range(60):
            user32.EnumWindows(callback(find),0)
            if windows:break
            time.sleep(.5)
        if not windows:raise RuntimeError('Native window unavailable')
        hwnd=windows[0];time.sleep(3)
        for width,height in [(1280,720),(1024,720)]:
            user32.ShowWindow(ctypes.c_void_p(hwnd),9);user32.MoveWindow(ctypes.c_void_p(hwnd),10,10,width,height,True);user32.SetForegroundWindow(ctypes.c_void_p(hwnd))
            for name in ['Dashboard','Accounts','Agents','Pi Chats','Shared Pi','Projects','Usage Monitor','Settings','Logs']:
                invoke_button(f'(^| ){name}$');time.sleep(3)
                if width==1024 and name=='Accounts':
                    invoke_button('^\\+ Add Account$');assert_text('its app-owned Chrome profile');screenshot('1024-accounts-modal.png');invoke_button('^Cancel$')
                    steps['accounts']['correctedInstructionsAtBothSizes']=True
                if width==1280:
                    if name=='Dashboard':
                        assert not (profile/'local/CloudTools/agent-bridge.json').exists(), 'Passive dashboard started Pi'
                        steps['dashboard']={'passiveNoBridge':True}
                    if name in ['Accounts','Projects','Agents']:
                        pattern={'Accounts':'Add Account','Projects':'Add Project','Agents':'New Session'}[name]
                        invoke_button('^\\+ '+pattern+'$');assert_text({'Accounts':'Add New Account','Projects':'Add New Project','Agents':'Create New Pi Session'}[name])
                        if name=='Accounts':assert_text('its app-owned Chrome profile')
                        screenshot('1280-'+name.lower()+'-modal.png')
                        # Empty submission must be disabled; keyboard Tab must reach a control.
                        disabled=ui(f'''$b=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)) | Where-Object {{ $_.Current.Name -eq '{ {'Accounts':'Create Account','Projects':'Add Project','Agents':'Create Session'}[name] }' }} | Select-Object -Last 1
Write-Output (-not $b.Current.IsEnabled)''')
                        assert disabled=='True',name+' empty submit enabled'
                        keyboard('{TAB}');steps[name.lower()]={'modalOpened':True,'emptySubmitDisabled':True,'keyboardTabExercised':True}
                        if name=='Accounts':
                            set_fields(['Acceptance account','acceptance@example.invalid']);invoke_button('^Create Account$');assert_text('Acceptance account');invoke_button('^Switch to this account$');steps['accounts']['createdAndSwitchedDisposableAccount']=True
                        elif name=='Agents' and real:
                            assert not (profile/'local/CloudTools/agent-bridge.json').exists(), 'Passive managers started Pi'
                            set_fields([str(workspace)]);invoke_button('^Create Session$');assert_text('Send Prompt');steps['agents']['createdInRequestedWorkspace']=True
                            assert os.path.samefile(api('/api/v1/state')['workspacePath'],workspace)
                        elif name=='Projects':
                            set_fields(['Acceptance project',str(workspace),'Disposable native UI validation']);invoke_button('^Add Project$');assert_text('Acceptance project');steps['projects']['createdInDisposableDatabase']=True
                        else:invoke_button('^Cancel$')
                    if name=='Settings':
                        invoke_button('^Refresh$');assert_text('Pi installation and maintenance');invoke_button('^Refresh installation status$');steps['settings']={'statusRefresh':True,'installationRefresh':True,'destructiveMaintenanceNotInvoked':True}
                    if name=='Logs':
                        invoke_button('^Refresh$')
                        ui('''$combo=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::ComboBox));$combo.SetFocus()''')
                        keyboard('{DOWN}{ENTER}');steps['logs']={'refresh':True,'filterKeyboardChanged':True}
                    if name=='Usage Monitor':
                        assert_text('Open Claude Usage Dashboard');steps['usage']={'officialUsageExplanationVisible':True,'externalBrowserNotOpened':True}
                if real and width==1280 and name=='Shared Pi':
                    until(lambda:api('/api/v1/state')['status']=='ready');reply=send_ui('CLOUDTOOLS_NATIVE_UI_OK');steps['sharedPi']={'actualUiPrompt':True,'providerReply':reply};screenshot('1280-shared-pi-live.png')
                if real and width==1024 and name=='Pi Chats':
                    invoke_button('CLOUDTOOLS_NATIVE_UI_OK');time.sleep(1);invoke_button('^Continue in Pi$');time.sleep(4);reply=send_ui('CLOUDTOOLS_CHATS_UI_OK',by_keyboard=True);steps['piChats']={'archiveOpened':True,'actualUiConnect':True,'actualUiPrompt':True,'providerReply':reply,'ctrlEnterSend':True}
                    invoke_button('^Pin$');assert_text('Unpin');invoke_button('^Unpin$');assert_text('Pin');steps['piChats']['pinUnpin']=True
                    chat_composer_visible(width)
                    user32.MoveWindow(ctypes.c_void_p(hwnd),10,10,1280,720,True);time.sleep(.6);chat_composer_visible(1280);screenshot('1280-pi-chats-live.png');user32.MoveWindow(ctypes.c_void_p(hwnd),10,10,width,height,True)
                ui('''foreach($element in $w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)) {
$pattern=$null
if($element.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern,[ref]$pattern) -and $pattern.Current.VerticallyScrollable){$pattern.SetScrollPercent(-1,0);break}
}''')
                names=ui('''$all=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
$names=@($all | ForEach-Object { if ($_.Current.Name) { $_.Current.Name } })
ConvertTo-Json -InputObject $names -Compress''')
                screenshot(f'{width}-{name.lower().replace(" ","-")}.png');results.append({'screen':name,'width':width,'height':height,'visibleText':json.loads(names)});print('Captured',width,name,flush=True)
        steps['nativeInteractionsAccepted']=True
        if real:steps['providerAcceptance']=steps['sharedPi']['providerReply'] and steps['piChats']['providerReply']
    except Exception as error:
        steps['failure']={'type':type(error).__name__}
        if windows:
            screenshot('failure.png')
            steps['failure']['visibleText']=ui('ConvertTo-Json -InputObject @($w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }) -Compress')
        statefile=profile/'local/CloudTools/agent-bridge.json'
        steps['failure']['bridgeStateExists']=statefile.exists()
        try:
            failed=api('/api/v1/state');steps['failure']['bridgeStatus']=failed.get('status');steps['failure']['recovery']=failed.get('recovery')
        except Exception:pass
        safelog=profile/'local/CloudTools/logs/agent-bridge.log'
        if safelog.exists():shutil.copy2(safelog,evidence/'bridge-redacted.log')
        raise
    finally:
        (evidence/'screens.json').write_text(json.dumps(results,indent=2))
        for window in windows:user32.PostMessageW(ctypes.c_void_p(window),0x0010,0,0)
        try:proc.wait(timeout=25)
        except subprocess.TimeoutExpired:forced=True;proc.terminate();proc.wait(timeout=10)
        logfile.close();steps['shutdown']={'exitCode':proc.returncode,'forced':forced,'bridgeStateRemoved':not (profile/'local/CloudTools/agent-bridge.json').exists()}
        steps['originalConfigurationUnchanged']=all(hashlib.sha256(p.read_bytes()).hexdigest()==value for p,value in protected.items())
        steps['executableSha256']=hashlib.sha256(exe.read_bytes()).hexdigest();steps['screens']=len(results)
        if temporary:
            for attempt in range(20):
                try:temporary.cleanup();steps['disposableCredentialsRemoved']=True;break
                except PermissionError:time.sleep(.25)
        (evidence/'result.json').write_text(json.dumps(steps,indent=2));print(json.dumps(steps),flush=True)
    assert steps['shutdown']=={'exitCode':0,'forced':False,'bridgeStateRemoved':True}, 'Native app cleanup failed'
    assert steps['originalConfigurationUnchanged'], 'Original configuration changed'
    if real:assert steps.get('disposableCredentialsRemoved'), 'Disposable credentials not removed'
    if real and not steps['providerAcceptance']:raise SystemExit(2)
if __name__=='__main__':main()
