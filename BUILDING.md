# Build ClaudeTools / CloudTools

The GitHub repository name is ClaudeTools. The existing application, package identifiers, executable, and installer continue to use CloudTools 0.2.2.

Use Windows x64 with an appropriate MSVC C++ toolchain, Windows SDK, Node/npm, Rust/Cargo, and Python. Observed versions are recorded in the qualification reports; clean-machine reproducibility is not established. Work in a disposable checkout and keep caches/build output on a suitable drive.

```powershell
npm ci
npm --prefix mcp-server ci
```

Provision isolated Python/PyInstaller build dependencies from `maintenance-source/Pi Chats Source/requirements-build.txt`, then set `CLOUDTOOLS_PYTHON_DEPS` to that isolated dependency directory. The source tree does not vendor these dependencies.

```powershell
npm run build:release
npm run tauri -- build --no-bundle --ci --target x86_64-pc-windows-msvc
```

Use the Tauri CLI production build so the frontend is embedded correctly. A direct Cargo binary build alone was insufficient for the qualified production frontend. Release resources, including the maintenance helper and Desktop extension, must be built before packaging.

## NSIS setup

Compile without running the installer. Set `CLOUDTOOLS_INSTALLER_PAYLOAD` to a directory containing the production `cloudtools.exe`, helper, three root MCP bundles, three `claude-code` bundles, Desktop `.mcpb`, and LICENSE. The release receipt lists the exact filenames.

```powershell
$env:CLOUDTOOLS_INSTALLER_PAYLOAD = 'D:\build\cloudtools-payload'
$env:CLOUDTOOLS_NSIS_MAKENSIS = 'D:\tools\NSIS\Bin\makensis.exe'
python scripts/build_github_setup.py
```

The script compiles the C# guard with the Windows .NET compiler and writes the setup/receipt/logs under ignored `.build/github-installer`. It does not run the setup. The broader historical MSI/NSIS driver remains `scripts/package_installers.py`; only the new NSIS workflow has a fresh packaging receipt here.

The current NSIS authoring includes the helper, Desktop extension, and license and removes only those exact installed files during uninstall. Installation/upgrade/uninstall need a qualified disposable Windows environment; successful compilation or archive extraction does not qualify lifecycle behavior. Both the application and setup are unsigned.

## Relevant tests

```powershell
node scripts/test_installer_policy.mjs
cargo test --locked --offline --release --target x86_64-pc-windows-msvc --bin cloudtools --manifest-path src-tauri/Cargo.toml -- --test-threads=1
```

For the Python longpath regression, run `python -B -m unittest -v test_uninstall_longpaths.py` from `maintenance-source/Pi Chats Source/native`. Some JS/Desktop tests require their documented native fixture host; authentication and live-provider tests require separate explicit prerequisites. Historical passing tests bind their recorded artifacts and do not automatically qualify a rebuild.
