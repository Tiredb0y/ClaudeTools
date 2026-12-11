#!/usr/bin/env node
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { FileOperations } from "./fileOperations.js";
import { ShellOperations } from "./shellOperations.js";
import { PiSessionManager } from "./piSession.js";

/**
 * CloudTools v2.0 MCP Server
 * 
 * Architecture: Claude as Controller, Pi as Runtime
 * 
 * This server provides:
 * - Direct file operations (read, write, edit, delete, list, search, grep)
 * - Direct shell execution (execute, spawn, kill, read output)
 * - Pi session management (start, send message, execute task, abort)
 * 
 * Claude Desktop can use these tools to directly control development workflows
 * without delegating high-level thinking to Pi.
 */

class CloudToolsMcpServer {
  private server: Server;
  private fileOps: FileOperations;
  private shellOps: ShellOperations;
  private piSessions: PiSessionManager;

  constructor(workspaceRoot: string) {
    this.server = new Server(
      {
        name: "cloudtools-v2",
        version: "2.0.0",
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.fileOps = new FileOperations(workspaceRoot);
    this.shellOps = new ShellOperations(workspaceRoot);
    this.piSessions = new PiSessionManager();

    this.setupToolHandlers();
    this.setupErrorHandling();
  }

  private setupErrorHandling() {
    this.server.onerror = (error) => {
      console.error("[MCP Error]", error);
    };

    process.on("SIGINT", async () => {
      await this.cleanup();
      process.exit(0);
    });

    process.on("SIGTERM", async () => {
      await this.cleanup();
      process.exit(0);
    });
  }

  private async cleanup() {
    console.error("[MCP] Cleaning up...");
    await this.shellOps.cleanup();
    await this.piSessions.cleanup();
  }

  private setupToolHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => {
      return {
        tools: [
          // ===== FILE OPERATIONS =====
          {
            name: "fs_read_file",
            description: "Read a file and return its contents. Use this to analyze code, configs, or any text file.",
            inputSchema: {
              type: "object",
              properties: {
                workspace_path: {
                  type: "string",
                  description: "Absolute path to the workspace/project root",
                },
                file_path: {
                  type: "string",
                  description: "Path to file (relative to workspace or absolute)",
                },
              },
              required: ["workspace_path", "file_path"],
            },
          },
          {
            name: "fs_write_file",
            description: "Write content to a file (creates new or overwrites existing). Use this to create or completely replace files.",
            inputSchema: {
              type: "object",
              properties: {
                workspace_path: {
                  type: "string",
                  description: "Absolute path to the workspace/project root",
                },
                file_path: {
                  type: "string",
                  description: "Path to file (relative to workspace or absolute)",
                },
                content: {
                  type: "string",
                  description: "Full content to write to the file",
                },
              },
              required: ["workspace_path", "file_path", "content"],
            },
          },
          {
            name: "fs_edit_file",
            description: "Edit a file with precise text replacements. Each oldText must match exactly once in the file. Use this for surgical code changes.",
            inputSchema: {
              type: "object",
              properties: {
                workspace_path: {
                  type: "string",
                  description: "Absolute path to the workspace/project root",
                },
                file_path: {
                  type: "string",
                  description: "Path to file (relative to workspace or absolute)",
                },
                edits: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      oldText: {
                        type: "string",
                        description: "Exact text to find (must be unique in file)",
                      },
                      newText: {
                        type: "string",
                        description: "Replacement text",
                      },
                    },
                    required: ["oldText", "newText"],
                  },
                  description: "Array of text replacements to apply",
                },
              },
              required: ["workspace_path", "file_path", "edits"],
            },
          },
          {
            name: "fs_delete_file",
            description: "Delete a file. Use with caution.",
            inputSchema: {
              type: "object",
              properties: {
                workspace_path: {
                  type: "string",
                  description: "Absolute path to the workspace/project root",
                },
                file_path: {
                  type: "string",
                  description: "Path to file (relative to workspace or absolute)",
                },
              },
              required: ["workspace_path", "file_path"],
            },
          },
          {
            name: "fs_list_directory",
            description: "List contents of a directory (optionally recursive). Use this to explore project structure.",
            inputSchema: {
              type: "object",
              properties: {
                workspace_path: {
                  type: "string",
                  description: "Absolute path to the workspace/project root",
                },
                directory_path: {
                  type: "string",
                  description: "Path to directory (relative to workspace or absolute). Omit to list workspace root.",
                },
                recursive: {
                  type: "boolean",
                  description: "Whether to list recursively (default: false)",
                },
                max_depth: {
                  type: "number",
                  description: "Maximum recursion depth (default: 5)",
                },
              },
              required: ["workspace_path"],
            },
          },
          {
            name: "fs_search_files",
            description: "Search for files matching a glob pattern (e.g., '**/*.ts' for all TypeScript files). Use this to find specific file types.",
            inputSchema: {
              type: "object",
              properties: {
                workspace_path: {
                  type: "string",
                  description: "Absolute path to the workspace/project root",
                },
                pattern: {
                  type: "string",
                  description: "Glob pattern (e.g., '**/*.ts', 'src/**/*.js')",
                },
                exclude: {
                  type: "array",
                  items: { type: "string" },
                  description: "Patterns to exclude (default: node_modules, .git, dist, build)",
                },
              },
              required: ["workspace_path", "pattern"],
            },
          },
          {
            name: "fs_grep",
            description: "Search file contents for a pattern (like grep). Returns matches with file, line number, and content. Use this to find code patterns.",
            inputSchema: {
              type: "object",
              properties: {
                workspace_path: {
                  type: "string",
                  description: "Absolute path to the workspace/project root",
                },
                pattern: {
                  type: "string",
                  description: "Regex pattern to search for",
                },
                file_pattern: {
                  type: "string",
                  description: "Glob pattern for files to search (default: **/*)",
                },
                case_sensitive: {
                  type: "boolean",
                  description: "Whether search is case sensitive (default: false)",
                },
                max_results: {
                  type: "number",
                  description: "Maximum number of results (default: 100)",
                },
              },
              required: ["workspace_path", "pattern"],
            },
          },

          // ===== SHELL OPERATIONS =====
          {
            name: "shell_execute",
            description: "Execute a shell command and wait for completion. Returns stdout, stderr, and exit code. Use this to run builds, tests, linters, etc.",
            inputSchema: {
              type: "object",
              properties: {
                command: {
                  type: "string",
                  description: "Command to execute (e.g., 'npm test', 'cargo build')",
                },
                workspace_path: {
                  type: "string",
                  description: "Absolute path to the workspace (working directory)",
                },
                timeout: {
                  type: "number",
                  description: "Timeout in milliseconds (default: 60000 = 1 minute)",
                },
                env: {
                  type: "object",
                  description: "Environment variables to set",
                },
              },
              required: ["command", "workspace_path"],
            },
          },
          {
            name: "shell_spawn",
            description: "Spawn a long-running process (e.g., dev server). Returns process_id for later management. Use this to start servers, watchers, etc.",
            inputSchema: {
              type: "object",
              properties: {
                command: {
                  type: "string",
                  description: "Command to spawn (e.g., 'npm run dev')",
                },
                workspace_path: {
                  type: "string",
                  description: "Absolute path to the workspace (working directory)",
                },
                env: {
                  type: "object",
                  description: "Environment variables to set",
                },
              },
              required: ["command", "workspace_path"],
            },
          },
          {
            name: "shell_kill",
            description: "Kill a spawned process by process_id. Use this to stop servers or long-running tasks.",
            inputSchema: {
              type: "object",
              properties: {
                process_id: {
                  type: "string",
                  description: "Process ID from shell_spawn",
                },
              },
              required: ["process_id"],
            },
          },
          {
            name: "shell_read_output",
            description: "Read stdout/stderr from a spawned process. Use this to check on running servers or background tasks.",
            inputSchema: {
              type: "object",
              properties: {
                process_id: {
                  type: "string",
                  description: "Process ID from shell_spawn",
                },
                clear_buffer: {
                  type: "boolean",
                  description: "Whether to clear the output buffer after reading (default: false)",
                },
              },
              required: ["process_id"],
            },
          },
          {
            name: "shell_list_processes",
            description: "List all spawned processes. Use this to see what's currently running.",
            inputSchema: {
              type: "object",
              properties: {},
            },
          },

          // ===== PI SESSION MANAGEMENT =====
          {
            name: "pi_start_session",
            description: "Connect to or reuse the one shared persistent FCC-backed Pi RPC session used by the terminal and CloudTools UI. Never starts a duplicate Pi process. Does not change provider, model, endpoint, or Pi configuration.",
            inputSchema: {
              type: "object",
              properties: {
                workspace_path: {
                  type: "string",
                  description: "Absolute path to the workspace/project root",
                },
                model: {
                  type: "string",
                  description: "Ignored for the shared session. The existing FCC/Pi-selected model is preserved.",
                },
                session_name: {
                  type: "string",
                  description: "Compatibility-only; the existing shared session name is preserved.",
                },
              },
              required: ["workspace_path"],
            },
          },
          {
            name: "pi_send_message",
            description: "Send a prompt to the same persistent FCC-backed Pi session used by CloudTools UI and the terminal. Get the current session ID with pi_list_sessions; no new Pi process is started.",
            inputSchema: {
              type: "object",
              properties: {
                session_id: {
                  type: "string",
                  description: "Session ID from pi_start_session",
                },
                message: {
                  type: "string",
                  description: "Message/prompt to send to Pi",
                },
                files: {
                  type: "array",
                  items: { type: "string" },
                  description: "Optional list of file paths to include in context",
                },
                timeout: {
                  type: "number",
                  description: "Timeout in milliseconds (default: 300000 = 5 minutes)",
                },
              },
              required: ["message"],
            },
          },
          {
            name: "pi_execute_task",
            description: "Submit a task to the shared persistent FCC-backed Pi session. It is not a one-off process and will not close the session.",
            inputSchema: {
              type: "object",
              properties: {
                workspace_path: {
                  type: "string",
                  description: "Absolute path to the workspace/project root",
                },
                prompt: {
                  type: "string",
                  description: "Task/prompt for Pi to execute",
                },
                model: {
                  type: "string",
                  description: "Ignored for the shared session. Existing FCC/Pi model is preserved.",
                },
                files: {
                  type: "array",
                  items: { type: "string" },
                  description: "Optional list of file paths to include",
                },
                timeout: {
                  type: "number",
                  description: "Timeout in milliseconds (default: 300000 = 5 minutes)",
                },
              },
              required: ["workspace_path", "prompt"],
            },
          },
          {
            name: "pi_abort_session",
            description: "Stop the current shared Pi operation without terminating the persistent fcc-pi process. This session is shared with CloudTools UI and terminal.",
            inputSchema: {
              type: "object",
              properties: {
                session_id: {
                  type: "string",
                  description: "Session ID to abort",
                },
              },
            },
          },
          {
            name: "pi_get_status",
            description: "Get live status, current model, process PID, session file, and conversation metadata for the shared persistent Pi RPC process.",
            inputSchema: {
              type: "object",
              properties: {
                session_id: {
                  type: "string",
                  description: "Session ID",
                },
              },
            },
          },
          {
            name: "pi_list_sessions",
            description: "List the shared persistent Pi session started by pi-claude. If it is not running, start it first with the pi-claude launcher.",
            inputSchema: {
              type: "object",
              properties: {},
            },
          },
        ] as Tool[],
      };
    });

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;

      try {
        let result;
        
        // Type assertion for args
        const typedArgs = args as any;

        // File Operations (workspace is bound at MCP server startup)
        if (name === "fs_read_file") {
          result = await this.fileOps.readFile(typedArgs);
        } else if (name === "fs_write_file") {
          result = await this.fileOps.writeFile(typedArgs);
        } else if (name === "fs_edit_file") {
          result = await this.fileOps.editFile(typedArgs);
        } else if (name === "fs_delete_file") {
          result = await this.fileOps.deleteFile(typedArgs);
        } else if (name === "fs_list_directory") {
          result = await this.fileOps.listDirectory(typedArgs);
        } else if (name === "fs_search_files") {
          result = await this.fileOps.searchFiles(typedArgs);
        } else if (name === "fs_grep") {
          result = await this.fileOps.grepFiles(typedArgs);
        }
        // Shell operations use the configured cwd but can access the local system.
        else if (name === "shell_execute") {
          result = await this.shellOps.executeCommand(typedArgs);
        } else if (name === "shell_spawn") {
          result = await this.shellOps.spawnProcess(typedArgs);
        } else if (name === "shell_kill") {
          result = await this.shellOps.killProcess(typedArgs);
        } else if (name === "shell_read_output") {
          result = await this.shellOps.readProcessOutput(typedArgs);
        } else if (name === "shell_list_processes") {
          result = await this.shellOps.listProcesses();
        }
        // Pi Session Management
        else if (name === "pi_start_session") {
          result = await this.piSessions.startSession(typedArgs);
        } else if (name === "pi_send_message") {
          result = await this.piSessions.sendMessage(typedArgs);
        } else if (name === "pi_execute_task") {
          result = await this.piSessions.executeTask(typedArgs);
        } else if (name === "pi_abort_session") {
          result = await this.piSessions.abortSession(typedArgs);
        } else if (name === "pi_get_status") {
          result = await this.piSessions.getSessionStatus(typedArgs);
        } else if (name === "pi_list_sessions") {
          result = await this.piSessions.listSessions();
        } else {
          return {
            content: [
              {
                type: "text" as const,
                text: `Unknown tool: ${name}`,
              },
            ],
            isError: true,
          };
        }

        // Format response
        if (result.success) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(result.data, null, 2),
              },
            ],
          };
        } else {
          // Keep the structured payload on failure too (stdout, stderr,
          // exit_code, killed, duration_ms...). Without it a failed
          // command gives the caller no way to diagnose what happened.
          const detail =
            result.data && typeof result.data === "object"
              ? {
                  ...(result.data as Record<string, unknown>),
                  error: result.error || "Unknown error",
                }
              : { error: result.error || "Unknown error" };

          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(detail, null, 2),
              },
            ],
            isError: true,
          };
        }
      } catch (error: any) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error executing ${name}: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    });
  }

  async run() {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error("CloudTools v2.0 MCP Server running on stdio");
  }
}

// Start server
function configuredWorkspace(): string {
  const inline = process.argv.find((arg) => arg.startsWith("--workspace="));
  const flagIndex = process.argv.indexOf("--workspace");
  const argument = inline?.slice("--workspace=".length) || (flagIndex >= 0 ? process.argv[flagIndex + 1] : undefined);
  const configured = process.env.CLOUDTOOLS_MCP_WORKSPACE || argument || process.cwd();
  if (!path.isAbsolute(configured)) throw new Error("MCP workspace must be an absolute path");
  return path.resolve(configured);
}

const server = new CloudToolsMcpServer(configuredWorkspace());
server.run().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
