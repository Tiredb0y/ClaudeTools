# Building on Windows

This is an unsigned local source candidate, not a supported installer or verified portable release. Use an isolated copy and do not run MSI/NSIS output on a primary host.

## Dependencies and environment

Recorded local checks used Windows 10 Pro x64 build 19045, Node.js 26.13.1, npm 11.20.0, Rust/Cargo 1.100.0, and the MSVC Windows target. These observed versions are not a support guarantee. Use compatible Windows C++ build tools and SDK. Clean dependency installation, online dependency resolution, and fully offline clean builds have not been verified.

```powershell
npm ci
npm --prefix mcp-server ci
```

## Build commands

```powershell
npm run build:all
npm run build:claude
npm run build:desktop-extension
npm run build:release
```

For the maintenance helper, provision an isolated PyInstaller dependency tree and set `$env:CLOUDTOOLS_PYTHON_DEPS` to its directory before building. `maintenance-source/Pi Chats Source/requirements-build.txt` records the source package requirements; this project does not vendor Python build dependencies. Build caches and output stay under the ignored `.build` directory unless a tool is explicitly configured otherwise.

`build:release` prepares frontend/MCP outputs, Claude resources, the Desktop extension, and the maintenance helper. The exact maintenance source snapshot used for local qualification is retained under `maintenance-source/Pi Chats Source/native`, with its pinned build requirements alongside it. The helper uses an isolated PyInstaller dependency tree supplied through `CLOUDTOOLS_PYTHON_DEPS` (or `.build/python-deps` by default); dependencies are not vendored. Settings retains confirmation and cancellation controls. Public redistribution rights for the maintenance implementation remain unresolved. The retained installer packaging driver is `scripts/package_installers.py`; it writes regenerated packages only under ignored `.build/installer-output` and does not launch them.

The extension integration script may require a live, matching synthetic native bridge fixture. A standalone fail-closed result without that host is a fixture-precondition result, not an application test.

## Native tests

The candidate's complete native binary-test harness was executed with no test filters, one thread, offline dependencies, and guarded output/temp paths:

```powershell
cargo test --locked --offline --bin cloudtools --manifest-path src-tauri/Cargo.toml -- --test-threads=1
```

Run this from the CloudTools project root. The recorded full-candidate run used the same target with an absolute manifest path and working directory `src-tauri`; see `TEST_RESULTS.md` for its receipt and scope. It is a unit/fixture result only.

## Tauri and installers

The base and Desktop-bridge Tauri configurations prepare release resources via `npm run build:release`. This revision does not claim a verified full Tauri application bundle, portable layout, installer, signing flow, or clean-machine installation. Installer/upgrade/uninstall and real Desktop/model acceptance remain untested. Do not execute installers on a primary machine.
