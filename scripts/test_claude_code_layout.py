"""Read-only installer extraction and standalone resource fixtures; NEVER install."""
from pathlib import Path
import hashlib,json,os,shutil,subprocess,sys
from test_installed_layout import extracted_layout,disposable_directory,assert_packaged_app
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'.build/claude-code-integration'
CANDIDATE=OUT/'candidate'
result={'passed':False,'hostInstallersExecuted':False,'installerLifecycleAccepted':False,'modelAcceptance':False,'layouts':{}}
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
try:
 seven=shutil.which('7z');assert seven,'7z required'
 with disposable_directory() as temp:
  msi=next((CANDIDATE/'installers').glob('*.msi'));nsis=next((CANDIDATE/'installers').glob('*setup.exe'))
  msi_root=extracted_layout(msi,seven,temp/'msi')
  nsis_root=temp/'nsis';subprocess.run([seven,'x',str(nsis),'-o'+str(nsis_root),'-y'],check=True,capture_output=True)
  for kind,layout,marker in [('msi',msi_root,'MSI'),('nsis',nsis_root,'NSS')]:
   apps=list(layout.rglob('cloudtools.exe'));assert len(apps)==1
   app=apps[0];base=app.parent;portable=CANDIDATE/'portable'
   expected=['cloudtools.exe','pi-maintenance.exe','agentBridge.mjs','index.mjs','terminal.mjs','claude-code/claudeCodeHost.mjs','claude-code/claudeCodeMcpProxy.mjs','claude-code/index.mjs']
   actual={}
   for name in expected:
    path=base/name;assert path.is_file(),f'{kind}: missing {name}'
    if name=='cloudtools.exe':assert_packaged_app(portable/name,path,marker)
    else:assert sha(path)==sha(portable/name),f'{kind}: stale {name}'
    actual[name]={'bytes':path.stat().st_size,'sha256':sha(path)}
   assert not list(base.rglob('node_modules'))
   env=dict(os.environ);env.update(CLOUDTOOLS_TEST_ATTEMPT=f'layout-{kind}-fixture',CLOUDTOOLS_TEST_CLAUDE_RESOURCES=str(base/'claude-code'),CLOUDTOOLS_TEST_CLAUDE_OWNER=str(app),CLOUDTOOLS_TEST_SKIP_EXPIRY='1')
   subprocess.run(['node','scripts/test_claude_code_integration.mjs'],cwd=ROOT,env=env,check=True,timeout=180)
   # Shared Pi behavior remains a separate fixture regression.
   env['CLOUDTOOLS_TEST_RESOURCE_DIR']=str(base)
   subprocess.run(['node','test-agent-bridge.mjs'],cwd=ROOT/'mcp-server',env=env,check=True,timeout=240)
   result['layouts'][kind]={'accepted':True,'files':actual,'fixtureProviderAcceptance':False,'normalBundleMarkerOnly':True}
 result['passed']=True
except Exception as error:
 result['error']=type(error).__name__+': '+str(error)
finally:
 (OUT/'packaging-layout.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
if not result['passed']:sys.exit(1)
