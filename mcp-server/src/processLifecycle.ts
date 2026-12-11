import type { ChildProcess } from "node:child_process";

export const PI_STOP_GRACE_MS = 8000;
export const PI_STOP_FORCE_MS = 3000;
export const FCC_STOP_GRACE_MS = 2000;
export const FCC_STOP_FORCE_MS = 2000;

// Act only on the retained ChildProcess, never a PID lookup or process basename.
export function stopOwnedChild(child: ChildProcess, graceMs: number, forceMs: number): Promise<void> {
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (exited()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let gracefulTimer: ReturnType<typeof setTimeout> | undefined;
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(gracefulTimer);
      clearTimeout(forceTimer);
      child.removeListener("exit", onExit);
      error ? reject(error) : resolve();
    };
    const onExit = () => finish();
    child.once("exit", onExit);
    if (exited()) return finish();
    gracefulTimer = setTimeout(() => {
      if (exited()) return finish();
      // Install the deadline before kill: a mocked or fast child can exit synchronously.
      forceTimer = setTimeout(() => {
        finish(exited() ? undefined : new Error("Owned process did not exit; outcome remains uncertain"));
      }, forceMs);
      try { child.kill(); }
      catch { finish(new Error("Could not stop the owned process; outcome remains uncertain")); }
    }, graceMs);
    try { child.stdin?.end(); }
    catch { /* The bounded termination path still runs when stdin is already closed. */ }
  });
}
