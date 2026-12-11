import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const installer = fs.readFileSync(path.join(root, 'src-tauri/installer/installer.nsi'), 'utf8');
const wix = fs.readFileSync(path.join(root, 'src-tauri/installer/main.wxs'), 'utf8');
const guard = fs.readFileSync(path.join(root, 'src-tauri/installer/InstallerGuard.cs'), 'utf8');
const config = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const tests = [
  ['per-user MSI authoring', () => { assert.match(wix, /InstallScope="perUser"/); assert.match(wix, /InstallPrivileges="limited"/); assert.doesNotMatch(wix, /InstallScope="perMachine"/); }],
  ['per-user NSIS authoring', () => { assert.match(installer, /RequestExecutionLevel user/); assert.match(installer, /SetShellVarContext current/); }],
  ['common approved install path', () => { assert.match(wix, /LocalAppDataFolder.*Programs\\CloudTools/); assert.match(installer, /InstallDir "\$LOCALAPPDATA\\Programs\\CloudTools"/); assert.match(installer, /StrCpy \$INSTDIR "\$LOCALAPPDATA\\Programs\\CloudTools"/); }],
  ['no machine-wide installer writes', () => { assert.doesNotMatch(wix, /Root="HKLM"/); assert.doesNotMatch(installer, /WriteReg(?:Str|DWORD).*HKLM/); }],
  ['downgrade and related-install rejection', () => { assert.match(wix, /Upgrade Id=/); assert.match(wix, /NOT RELATED_CLOUDTOOLS/); assert.match(guard, /existing or advertised CloudTools MSI/i); assert.match(guard, /historical or ambiguous CloudTools installation/); }],
  ['same-version and upgrade fail closed', () => { assert.match(wix, /NOT Installed OR REMOVE="ALL"/); assert.match(installer, /--preflight \$Mode/); assert.match(guard, /Reinstall\/repair and migration are blocked/i); }],
  ['WebView2 explicit consent', () => { assert.match(guard, /RuntimePresent\(\)/); assert.match(guard, /MessageBox\.Show/); assert.match(guard, /DownloadFile/); assert.match(guard, /VerifyMicrosoft/); }],
  ['unattended WebView2 fail closed', () => { assert.match(guard, /!interactive.*Compatible WebView2 is missing/s); assert.match(guard, /interactive prerequisite consent/); }],
  ['bootstrapper verification and exit handling', () => { assert.match(guard, /WinVerifyTrust/); assert.match(guard, /Microsoft Corporation/); assert.match(guard, /WaitForExit\(900000\)/); assert.match(guard, /child\.ExitCode/); }],
  ['preserve user data on uninstall', () => { assert.doesNotMatch(installer, /RMDir\s+\/r/i); assert.doesNotMatch(installer, /\$APPDATA|\$LOCALAPPDATA\\com\.cloudtools/i); assert.match(installer, /Exact installer payload only/); }],
  ['exact uninstall ownership', () => { assert.match(installer, /--validate-uninstall/); assert.match(installer, /Installer ownership could not be established/); assert.match(installer, /DeleteRegKey HKCU/); }],
  ['cross-format removal prohibited', () => { assert.match(installer, /InstallerFormat/); assert.match(guard, /automatic cross-format removal/); assert.doesNotMatch(installer, /msiexec|FindWixInstall/i); }],
  ['identity retained', () => { assert.match(wix, /Product Id="\{B332870E-6A13-4C23-B0EE-D64CC38CBA70\}"/); assert.match(wix, /UpgradeCode="\{167335A0-781C-5091-83F8-2FCC56B87BF8\}"/); assert.match(guard, /0\.2\.2/); }],
  ['restored path and reparse validation', () => { assert.match(guard, /ValidPath/); assert.match(guard, /ReparsePoint/); assert.match(guard, /current user/); }],
  ['payload follows preflight', () => { assert.ok(installer.indexOf('ExecWait') < installer.indexOf('File "${PAYLOADROOT}\\cloudtools.exe"')); assert.match(wix, /CloudToolsPreflight.*Before="InstallInitialize"/s); }],
  ['Tauri stock WebView behavior suppressed', () => { assert.deepEqual(config.bundle?.windows?.webviewInstallMode, {type:'skip'}); }],
];
const results=[];
for (const [name, fn] of tests) { try { fn(); results.push({name,status:'PASS'}); } catch (error) { results.push({name,status:'FAIL',error:String(error)}); } }
console.log(JSON.stringify({status: results.every(x=>x.status==='PASS')?'PASS':'FAIL', tests:results}, null, 2));
if (results.some(x=>x.status==='FAIL')) process.exitCode=1;
