// Schema 2 is deliberately isolated from the live, verified 0.1.1 endpoint.
import { readdir, lstat, open } from 'node:fs/promises';
import { windowsContext } from './windows-context.mjs';
import path from 'node:path';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const id = new RegExp(`^${uuid}$`, 'i');
export const validPipe = new RegExp(`^\\\\\\\\\\.\\\\pipe\\\\CloudTools\\.PiDesktop\\.v2\\.(${uuid})\\.(${uuid})$`, 'i');
export async function candidates() {
  const c = await windowsContext();
  const base = process.env.CLOUDTOOLS_BRIDGE_DISCOVERY_DIR || path.join(c.localAppData, 'CloudTools', 'desktop-pi-discovery-v2');
  const directory = path.join(base, `session-${c.sessionId}-${c.logonSid}`);
  for (const component of [base, directory]) {
    const stat = await lstat(component).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    if (!stat) return [];
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe discovery directory');
  }
  const entries = await readdir(directory);
  const names = entries.filter(n => new RegExp(`^${uuid}\\.${uuid}\\.json$`, 'i').test(n));
  if (names.length > 64) throw new Error('Too many bridge registrations. Close other CloudTools sessions.');
  const records = [];
  for (const name of names) {
    let handle;
    try {
      const file = path.join(directory, name); const before = await lstat(file);
      if (!before.isFile() || before.isSymbolicLink() || before.size > 2048) continue;
      handle = await open(file, 'r'); const after = await handle.stat();
      if (after.dev !== before.dev || after.ino !== before.ino || after.size > 2048 || !after.isFile()) continue;
      // Bound the actual read even if another same-account writer grows a fixture file.
      const buffer = Buffer.alloc(2049); const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > 2048) continue;
      const record = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
      const match = validPipe.exec(record.pipeName || '');
      if (record.schema !== 2 || !match || !id.test(record.bridgeId || '') || !id.test(record.instanceId || '') || match[1] !== record.bridgeId || match[2] !== record.instanceId || name !== `${record.bridgeId}.${record.instanceId}.json` || record.sessionId !== c.sessionId || record.logonSid !== c.logonSid || !Number.isSafeInteger(record.serverPid) || record.serverPid <= 0 || !/^\d{1,20}$/.test(record.serverCreated || '')) continue;
      records.push(Object.freeze(record));
    } catch { /* Invalid, interrupted and stale publication is not a usable endpoint. */ }
    finally { if (handle) await handle.close(); }
  }
  return records;
}
