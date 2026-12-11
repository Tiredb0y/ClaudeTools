"""Compile the per-user NSIS setup without running it. Supply an already-built payload."""
from pathlib import Path
import os, subprocess, json, hashlib

ROOT = Path(__file__).resolve().parents[1]

def main():
    payload = Path(os.environ.get('CLOUDTOOLS_INSTALLER_PAYLOAD', str(ROOT / 'src-tauri/target/x86_64-pc-windows-msvc/release'))).resolve()
    out = ROOT / '.build/github-installer'
    out.mkdir(parents=True, exist_ok=True)
    temp = out / 'temp'
    temp.mkdir(exist_ok=True)
    env = dict(os.environ, TMP=str(temp), TEMP=str(temp), TMPDIR=str(temp))
    csc = Path(os.environ.get('CLOUDTOOLS_CSC', str(Path(os.environ['SystemRoot']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')))
    nsis = Path(os.environ.get('CLOUDTOOLS_NSIS_MAKENSIS', str(Path(os.environ['LOCALAPPDATA']) / 'tauri/NSIS/Bin/makensis.exe')))
    names = ['cloudtools.exe', 'pi-maintenance.exe', 'agentBridge.mjs', 'index.mjs', 'terminal.mjs', 'claude-code/index.mjs', 'claude-code/claudeCodeHost.mjs', 'claude-code/claudeCodeMcpProxy.mjs', 'CloudTools-Desktop-Pi-Bridge-0.1.3.mcpb', 'LICENSE']
    for name in names:
        if not (payload / name).is_file():
            raise SystemExit('Required installer input missing: ' + name)
    guard = out / 'CloudToolsInstallerGuard.exe'
    setup = out / 'CloudTools_0.2.2_x64-setup.exe'
    commands = [
        [str(csc), '/nologo', '/target:exe', '/platform:x64', '/optimize+', '/reference:System.Windows.Forms.dll', '/out:' + str(guard), str(ROOT / 'src-tauri/installer/InstallerGuard.cs')],
        [str(nsis), '/V3', '/DOUTPUTFILE=' + str(setup), '/DPAYLOADROOT=' + str(payload), '/DGUARDPATH=' + str(guard), str(ROOT / 'src-tauri/installer/installer.nsi')],
    ]
    for index, command in enumerate(commands):
        with (out / f'build-{index}.log').open('wb') as log:
            subprocess.run(command, cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=180)
    digest = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
    result = {'status': 'PASS', 'scope': 'Compilation only; installer never executed; unsigned prerelease; lifecycle remains BLOCKED', 'setupSha256': digest(setup), 'setupBytes': setup.stat().st_size, 'payload': [{'path': name, 'sha256': digest(payload / name)} for name in names]}
    (out / 'BUILD_RECEIPT.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(result, indent=2))

if __name__ == '__main__':
    main()
