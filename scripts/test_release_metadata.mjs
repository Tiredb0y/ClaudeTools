import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const packageJson = readJson('package.json');
const lockJson = readJson('package-lock.json');
const tauri = readJson('src-tauri/tauri.conf.json');
const overlay = readJson('src-tauri/tauri.desktop-bridge.conf.json');
const extension = readJson('desktop-pi-extension/manifest.json');

assert.equal(packageJson.version, '0.2.2');
assert.equal(lockJson.version, packageJson.version);
assert.equal(lockJson.packages[''].version, packageJson.version);
assert.equal(tauri.version, packageJson.version, 'base Tauri config must not retain the old version');
assert.equal(overlay.version, packageJson.version);
assert.equal(extension.version, '0.1.3');
assert.equal(extension.tools.length, 3);

const bridge = fs.readFileSync(path.join(root, 'src-tauri/src/desktop_pi_bridge.rs'), 'utf8');
assert.match(bridge, /env!\("CARGO_MANIFEST_DIR"\)/);
assert.match(bridge, /\.join\("scripts\/test_desktop_pi_extension\.mjs"\)/);
assert.match(bridge, /\.current_dir\(env!\("CARGO_MANIFEST_DIR"\)\)/);
assert.doesNotMatch(bridge, /arg\("scripts\/test_desktop_pi_extension\.mjs"\)\.current_dir\("\.\."\)/);

const nodeVersion = process.versions.node;
console.log(JSON.stringify({
  status: 'PASS',
  scope: 'source metadata and native packaged-test path regression',
  packageVersion: packageJson.version,
  tauriVersion: tauri.version,
  desktopOverlayVersion: overlay.version,
  extensionVersion: extension.version,
  nodeVersion,
}, null, 2));
