import { spawn, ChildProcess } from "child_process";
import path from "path";
import fs from "fs";

/**
 * Resolve a usable shell executable.
 * On Windows, Node's `shell: "cmd.exe"` fails with ENOENT when the child
 * environment lacks a meaningful PATH (as happens under Claude Desktop).
 * We therefore resolve an absolute path to the shell ourselves.
 */
function resolveShell(): { file: string; args: string[] } {
  if (process.platform !== "win32") {
    return { file: "/bin/sh", args: ["-c"] };
  }

  const sysRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";

  const cmdCandidates = [
    process.env.ComSpec,
    path.join(sysRoot, "System32", "cmd.exe"),
    "C:\\Windows\\System32\\cmd.exe",
  ].filter(Boolean) as string[];

  for (const candidate of cmdCandidates) {
    try {
      if (fs.existsSync(candidate)) {
        return { file: candidate, args: ["/d", "/s", "/c"] };
      }
    } catch {
      // ignore and continue
    }
  }

  // Last resort: rely on PATH lookup
  return { file: "cmd.exe", args: ["/d", "/s", "/c"] };
}

/**
 * Shell Operations Module
 * Provides direct shell execution for Claude Desktop
 * All operations are restricted to registered workspace paths for security
 */

export interface ShellOperationResult {
  success: boolean;
  data?: any;
  error?: string;
}

interface SpawnedProcess {
  id: string;
  process: ChildProcess;
  workspacePath: string;
  command: string;
  startTime: number;
  stdout: string[];
  stderr: string[];
}

export class ShellOperations {
  private readonly workspaceRoot: string;
  private spawnedProcesses: Map<string, SpawnedProcess> = new Map();
  private readonly MAX_PROCESSES = 10;
  private readonly MAX_OUTPUT_LINES = 1000;

  constructor(workspaceRoot: string) {
    if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) throw new Error("MCP workspace must be an absolute path");
    this.workspaceRoot = fs.realpathSync(workspaceRoot);
    if (!fs.statSync(this.workspaceRoot).isDirectory()) throw new Error("Configured MCP workspace is not a directory");
  }

  private isPathAllowed(workspacePath: string): boolean {
    if (typeof workspacePath !== "string" || !path.isAbsolute(workspacePath)) return false;
    try {
      const requested = fs.realpathSync(workspacePath);
      return process.platform === "win32"
        ? requested.toLocaleLowerCase("en-US") === this.workspaceRoot.toLocaleLowerCase("en-US")
        : requested === this.workspaceRoot;
    } catch { return false; }
  }

  /**
   * Execute a shell command and wait for completion
   */
  async executeCommand(args: {
    command: string;
    workspace_path: string;
    timeout?: number;
    env?: Record<string, string>;
  }): Promise<ShellOperationResult> {
    try {
      if (!this.isPathAllowed(args.workspace_path)) {
        return {
          success: false,
          error: `Access denied: Workspace path not allowed: ${args.workspace_path}`,
        };
      }

      const timeout = args.timeout || 60000; // Default 60 seconds
      const maxBuffer = 10 * 1024 * 1024; // 10MB
      const startTime = Date.now();

      const shell = resolveShell();
      const child = spawn(shell.file, [...shell.args, args.command], {
        cwd: args.workspace_path,
        env: { ...process.env, ...args.env } as NodeJS.ProcessEnv,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let truncated = false;
      let timedOut = false;

      const appendLimited = (current: string, chunk: string): string => {
        const next = current + chunk;
        if (Buffer.byteLength(next, "utf-8") > maxBuffer) {
          truncated = true;
          return next.slice(0, maxBuffer);
        }
        return next;
      };

      child.stdout?.on("data", (d: Buffer) => {
        stdout = appendLimited(stdout, d.toString());
      });
      child.stderr?.on("data", (d: Buffer) => {
        stderr = appendLimited(stderr, d.toString());
      });

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }, timeout);

      const outcome = await new Promise<{ code: number | null; signal: string | null; spawnError?: Error }>(
        (resolve) => {
          child.on("error", (err) => resolve({ code: null, signal: null, spawnError: err }));
          child.on("close", (code, signal) => resolve({ code, signal }));
        }
      );

      clearTimeout(timer);

      const duration = Date.now() - startTime;

      if (outcome.spawnError) {
        return {
          success: false,
          error: `Failed to run shell "${shell.file}": ${outcome.spawnError.message}`,
          data: {
            command: args.command,
            shell: shell.file,
            stdout,
            stderr,
            exit_code: null,
            killed: false,
            signal: null,
            duration_ms: duration,
          },
        };
      }

      const exitCode = outcome.code === null ? (timedOut ? 124 : 1) : outcome.code;

      return {
        success: exitCode === 0,
        ...(exitCode === 0
          ? {}
          : {
              error: timedOut
                ? `Command timed out after ${timeout}ms`
                : `Command exited with code ${exitCode}`,
            }),
        data: {
          command: args.command,
          shell: shell.file,
          stdout,
          stderr,
          exit_code: exitCode,
          killed: timedOut,
          signal: outcome.signal,
          truncated,
          duration_ms: duration,
        },
      };
    } catch (error: any) {
      return {
        success: false,
        error: `Failed to execute command: ${error.message}`,
        data: {
          command: args.command,
          stdout: "",
          stderr: "",
          exit_code: null,
        },
      };
    }
  }

  /**
   * Spawn a long-running process
   */
  async spawnProcess(args: {
    command: string;
    workspace_path: string;
    env?: Record<string, string>;
  }): Promise<ShellOperationResult> {
    try {
      if (!this.isPathAllowed(args.workspace_path)) {
        return {
          success: false,
          error: `Access denied: Workspace path not allowed: ${args.workspace_path}`,
        };
      }

      if (this.spawnedProcesses.size >= this.MAX_PROCESSES) {
        return {
          success: false,
          error: `Maximum number of processes (${this.MAX_PROCESSES}) reached. Kill some processes first.`,
        };
      }

      const processId = `proc-${Date.now()}-${Math.random().toString(36).substring(7)}`;

      // Use an absolute shell path - a bare shell name fails with ENOENT
      // when the child environment lacks a usable PATH.
      const shell = resolveShell();
      const childProcess = spawn(shell.file, [...shell.args, args.command], {
        cwd: args.workspace_path,
        env: { ...process.env, ...args.env } as NodeJS.ProcessEnv,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const spawnedProc: SpawnedProcess = {
        id: processId,
        process: childProcess,
        workspacePath: args.workspace_path,
        command: args.command,
        startTime: Date.now(),
        stdout: [],
        stderr: [],
      };

      // Capture stdout
      childProcess.stdout?.on("data", (data: Buffer) => {
        const lines = data.toString().split("\n");
        spawnedProc.stdout.push(...lines);
        // Keep only last N lines
        if (spawnedProc.stdout.length > this.MAX_OUTPUT_LINES) {
          spawnedProc.stdout = spawnedProc.stdout.slice(-this.MAX_OUTPUT_LINES);
        }
      });

      // Capture stderr
      childProcess.stderr?.on("data", (data: Buffer) => {
        const lines = data.toString().split("\n");
        spawnedProc.stderr.push(...lines);
        if (spawnedProc.stderr.length > this.MAX_OUTPUT_LINES) {
          spawnedProc.stderr = spawnedProc.stderr.slice(-this.MAX_OUTPUT_LINES);
        }
      });

      // Handle process exit
      childProcess.on("close", (code) => {
        // Keep process info for a while even after exit
        setTimeout(() => {
          this.spawnedProcesses.delete(processId);
        }, 60000); // Keep for 1 minute after exit
      });

      this.spawnedProcesses.set(processId, spawnedProc);

      return {
        success: true,
        data: {
          process_id: processId,
          command: args.command,
          pid: childProcess.pid,
        },
      };
    } catch (error: any) {
      return {
        success: false,
        error: `Failed to spawn process: ${error.message}`,
      };
    }
  }

  /**
   * Kill a spawned process
   */
  async killProcess(args: { process_id: string }): Promise<ShellOperationResult> {
    try {
      const spawnedProc = this.spawnedProcesses.get(args.process_id);

      if (!spawnedProc) {
        return {
          success: false,
          error: `Process not found: ${args.process_id}`,
        };
      }

      const killed = spawnedProc.process.kill("SIGTERM");

      if (!killed) {
        // Try SIGKILL if SIGTERM fails
        setTimeout(() => {
          spawnedProc.process.kill("SIGKILL");
        }, 1000);
      }

      this.spawnedProcesses.delete(args.process_id);

      return {
        success: true,
        data: {
          process_id: args.process_id,
          killed: true,
        },
      };
    } catch (error: any) {
      return {
        success: false,
        error: `Failed to kill process: ${error.message}`,
      };
    }
  }

  /**
   * Read output from a spawned process
   */
  async readProcessOutput(args: {
    process_id: string;
    clear_buffer?: boolean;
  }): Promise<ShellOperationResult> {
    try {
      const spawnedProc = this.spawnedProcesses.get(args.process_id);

      if (!spawnedProc) {
        return {
          success: false,
          error: `Process not found: ${args.process_id}`,
        };
      }

      const stdout = spawnedProc.stdout.join("\n");
      const stderr = spawnedProc.stderr.join("\n");

      if (args.clear_buffer) {
        spawnedProc.stdout = [];
        spawnedProc.stderr = [];
      }

      const isRunning = !spawnedProc.process.killed && spawnedProc.process.exitCode === null;

      return {
        success: true,
        data: {
          process_id: args.process_id,
          command: spawnedProc.command,
          stdout: stdout,
          stderr: stderr,
          is_running: isRunning,
          exit_code: spawnedProc.process.exitCode,
          uptime_ms: Date.now() - spawnedProc.startTime,
        },
      };
    } catch (error: any) {
      return {
        success: false,
        error: `Failed to read process output: ${error.message}`,
      };
    }
  }

  /**
   * List all spawned processes
   */
  async listProcesses(): Promise<ShellOperationResult> {
    try {
      const processes = Array.from(this.spawnedProcesses.values()).map((proc) => ({
        process_id: proc.id,
        command: proc.command,
        workspace_path: proc.workspacePath,
        pid: proc.process.pid,
        is_running: !proc.process.killed && proc.process.exitCode === null,
        exit_code: proc.process.exitCode,
        uptime_ms: Date.now() - proc.startTime,
      }));

      return {
        success: true,
        data: {
          processes: processes,
          count: processes.length,
        },
      };
    } catch (error: any) {
      return {
        success: false,
        error: `Failed to list processes: ${error.message}`,
      };
    }
  }

  /**
   * Parse command string into executable and arguments
   */
  private parseCommand(command: string): string[] {
    // Simple parsing - handle quoted strings
    const parts: string[] = [];
    let current = "";
    let inQuote = false;
    let quoteChar = "";

    for (let i = 0; i < command.length; i++) {
      const char = command[i];

      if ((char === '"' || char === "'") && !inQuote) {
        inQuote = true;
        quoteChar = char;
      } else if (char === quoteChar && inQuote) {
        inQuote = false;
        quoteChar = "";
      } else if (char === " " && !inQuote) {
        if (current) {
          parts.push(current);
          current = "";
        }
      } else {
        current += char;
      }
    }

    if (current) {
      parts.push(current);
    }

    return parts.length > 0 ? parts : [command];
  }

  /**
   * Cleanup all spawned processes
   */
  async cleanup(): Promise<void> {
    for (const [processId, spawnedProc] of this.spawnedProcesses.entries()) {
      try {
        spawnedProc.process.kill("SIGTERM");
      } catch (error) {
        console.error(`Failed to kill process ${processId}:`, error);
      }
    }
    this.spawnedProcesses.clear();
  }
}
