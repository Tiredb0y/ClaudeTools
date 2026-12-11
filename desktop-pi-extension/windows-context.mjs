// Kernel token/Known Folder metadata from the bundled bounded IPC helper. No shell.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const helperPath = fileURLToPath(new URL('./bridge-pipe-client.exe', import.meta.url));
let context;
export function windowsContext() {
  if (!context) context = (async () => {
    if (process.platform !== 'win32') throw new Error('Secure Desktop discovery requires Windows');
    const { stdout } = await promisify(execFile)(helperPath, ['context'], { windowsHide: true, timeout: 5000, maxBuffer: 8192 });
    const c = JSON.parse(stdout);
    if (!/^S-1-5-5-\d+-\d+$/.test(c.logonSid) || !Number.isSafeInteger(c.sessionId) || c.sessionId < 0 || !path.isAbsolute(c.localAppData)) throw new Error('Invalid Windows logon identity');
    return Object.freeze(c);
  })();
  return context;
}
