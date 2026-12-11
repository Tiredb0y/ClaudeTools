import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";
import { glob } from "glob";

export interface FileOperationResult { success: boolean; data?: any; error?: string }

/**
 * MCP file access is restricted to one server-session workspace selected at
 * launch (CLOUDTOOLS_MCP_WORKSPACE or --workspace). Per-call workspace values
 * are assertions, not grants. Shell execution remains privileged, unsandboxed.
 */
export class FileOperations {
  private readonly configuredRoot: string;

  constructor(workspaceRoot: string) {
    if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) throw new Error("MCP workspace must be an absolute path");
    this.configuredRoot = path.resolve(workspaceRoot);
  }

  private async root(): Promise<string> {
    const root = await fs.realpath(this.configuredRoot);
    if (!(await fs.stat(root)).isDirectory()) throw new Error("Configured MCP workspace is not a directory");
    return root;
  }

  private inside(root: string, candidate: string): boolean {
    const relative = path.relative(root, candidate);
    const segments = relative.split(/[\\/]+/).filter(Boolean);
    const escaped = path.isAbsolute(relative) || segments.some((segment) => segment === "..");
    if (escaped) return false;
    // Windows filesystems are case-insensitive by default. Compare canonical
    // paths case-insensitively there; preserve POSIX case sensitivity.
    return process.platform === "win32"
      ? candidate.toLocaleLowerCase("en-US") === root.toLocaleLowerCase("en-US") || !escaped
      : true;
  }

  private async assertWorkspace(workspacePath: string): Promise<string> {
    if (typeof workspacePath !== "string" || !path.isAbsolute(workspacePath)) throw new Error("Workspace must be an absolute path");
    const root = await this.root();
    const asserted = await fs.realpath(workspacePath);
    const same = process.platform === "win32"
      ? asserted.toLocaleLowerCase("en-US") === root.toLocaleLowerCase("en-US")
      : asserted === root;
    if (!same) throw new Error("Workspace does not match this MCP server's configured workspace");
    return root;
  }

  private resolveLexically(root: string, requested: string): string {
    if (typeof requested !== "string" || requested.includes("\0")) throw new Error("Invalid file path");
    const absolute = path.isAbsolute(requested) ? path.resolve(requested) : path.resolve(root, requested);
    if (!this.inside(root, absolute)) throw new Error("Access denied: path escapes the configured workspace");
    return absolute;
  }

  /** Reject symlink/junction components, including a final dangling link. */
  private async validateComponents(root: string, target: string, allowMissing: boolean): Promise<void> {
    if (!this.inside(root, target)) throw new Error("Access denied: path escapes the configured workspace");
    const relative = path.relative(root, target);
    let current = root;
    const parts = relative ? relative.split(/[\\/]+/).filter(Boolean) : [];
    for (let index = 0; index < parts.length; index++) {
      current = path.join(current, parts[index]);
      let info;
      try { info = await fs.lstat(current); }
      catch (error) {
        if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (info.isSymbolicLink()) throw new Error("Access denied: symbolic links and junctions are not followed");
      const canonical = await fs.realpath(current);
      if (!this.inside(root, canonical)) throw new Error("Access denied: resolved path escapes the configured workspace");
    }
  }

  private async safeTarget(workspacePath: string, filePath: string, allowMissing = false): Promise<{ root: string; target: string }> {
    const root = await this.assertWorkspace(workspacePath);
    const target = this.resolveLexically(root, filePath);
    await this.validateComponents(root, target, allowMissing);
    return { root, target };
  }

  private async ensureDirectories(root: string, directory: string): Promise<void> {
    const relative = path.relative(root, directory);
    if (!this.inside(root, directory)) throw new Error("Access denied: directory escapes workspace");
    let current = root;
    for (const component of (relative ? relative.split(/[\\/]+/).filter(Boolean) : [])) {
      current = path.join(current, component);
      try { await fs.mkdir(current); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const info = await fs.lstat(current);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Access denied: unsafe directory component");
      const canonical = await fs.realpath(current);
      if (!this.inside(root, canonical)) throw new Error("Access denied: directory resolves outside workspace");
    }
  }

  private async readSafe(root: string, target: string): Promise<string> {
    await this.validateComponents(root, target, false);
    const handle = await fs.open(target, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error("Target is not a regular file");
      return await handle.readFile("utf8");
    } finally { await handle.close(); }
  }

  private async writeSafe(root: string, target: string, contents: string): Promise<void> {
    const parent = path.dirname(target);
    await this.ensureDirectories(root, parent);
    await this.validateComponents(root, target, true);
    const handle = await fs.open(target, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | (fsConstants.O_NOFOLLOW || 0), 0o600);
    try { await handle.writeFile(contents, "utf8"); }
    finally { await handle.close(); }
  }

  async readFile(args: { workspace_path: string; file_path: string }): Promise<FileOperationResult> {
    try {
      const { root, target } = await this.safeTarget(args.workspace_path, args.file_path);
      const content = await this.readSafe(root, target);
      return { success: true, data: { path: target, content, size: Buffer.byteLength(content, "utf8") } };
    } catch (error) { return { success: false, error: `Failed to read file: ${String(error)}` }; }
  }

  async writeFile(args: { workspace_path: string; file_path: string; content: string }): Promise<FileOperationResult> {
    try {
      if (typeof args.content !== "string") throw new Error("Content must be a string");
      const { root, target } = await this.safeTarget(args.workspace_path, args.file_path, true);
      await this.writeSafe(root, target, args.content);
      return { success: true, data: { path: target, size: Buffer.byteLength(args.content, "utf8") } };
    } catch (error) { return { success: false, error: `Failed to write file: ${String(error)}` }; }
  }

  async editFile(args: { workspace_path: string; file_path: string; edits: Array<{ oldText: string; newText: string }> }): Promise<FileOperationResult> {
    try {
      const { root, target } = await this.safeTarget(args.workspace_path, args.file_path);
      let content = await this.readSafe(root, target);
      const original = content;
      let applied = 0;
      for (const edit of args.edits) {
        if (typeof edit.oldText !== "string" || typeof edit.newText !== "string" || !edit.oldText) throw new Error("Edits require non-empty oldText and string newText");
        const occurrences = content.split(edit.oldText).length - 1;
        if (occurrences !== 1) throw new Error(`Edit requires a unique match; found ${occurrences}`);
        content = content.replace(edit.oldText, edit.newText);
        applied++;
      }
      if (content === original) throw new Error("No changes made to file");
      await this.writeSafe(root, target, content);
      return { success: true, data: { path: target, edits_applied: applied } };
    } catch (error) { return { success: false, error: `Failed to edit file: ${String(error)}` }; }
  }

  async deleteFile(args: { workspace_path: string; file_path: string }): Promise<FileOperationResult> {
    try {
      const { root, target } = await this.safeTarget(args.workspace_path, args.file_path);
      await this.validateComponents(root, target, false);
      const info = await fs.lstat(target);
      if (info.isDirectory()) throw new Error("Directory deletion is not supported");
      await fs.unlink(target);
      return { success: true, data: { path: target } };
    } catch (error) { return { success: false, error: `Failed to delete file: ${String(error)}` }; }
  }

  async listDirectory(args: { workspace_path: string; directory_path?: string; recursive?: boolean; max_depth?: number }): Promise<FileOperationResult> {
    try {
      const { root, target } = await this.safeTarget(args.workspace_path, args.directory_path || ".");
      const maxDepth = Math.max(1, Math.min(20, Math.trunc(args.max_depth || 5)));
      const items = await this.listRecursive(root, target, !!args.recursive, maxDepth, 0);
      return { success: true, data: { path: target, items } };
    } catch (error) { return { success: false, error: `Failed to list directory: ${String(error)}` }; }
  }

  private async listRecursive(root: string, directory: string, recursive: boolean, maxDepth: number, depth: number): Promise<any[]> {
    if (depth >= maxDepth) return [];
    await this.validateComponents(root, directory, false);
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const items: any[] = [];
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      try {
        await this.validateComponents(root, target, false);
        const info = await fs.lstat(target);
        if (info.isSymbolicLink()) continue;
        const item: any = { name: entry.name, path: target, type: info.isDirectory() ? "directory" : "file" };
        if (info.isFile()) item.size = info.size;
        if (info.isDirectory() && recursive) item.children = await this.listRecursive(root, target, true, maxDepth, depth + 1);
        items.push(item);
      } catch { /* skip entries that disappear or resolve unsafely during enumeration */ }
    }
    return items;
  }

  private validatePattern(pattern: string): string {
    if (typeof pattern !== "string" || !pattern || path.isAbsolute(pattern) || path.win32.isAbsolute(pattern) || pattern.includes("\0")) throw new Error("Search pattern must be a non-empty relative glob");
    const normalized = pattern.replace(/\\/g, "/");
    if (normalized.split("/").some((segment) => segment === "..")) throw new Error("Search pattern cannot traverse above the workspace");
    return normalized;
  }

  private async globSafe(root: string, pattern: string, ignore: string[]): Promise<string[]> {
    const matches = await glob(this.validatePattern(pattern), { cwd: root, ignore, nodir: true, absolute: false, follow: false });
    const safe: string[] = [];
    for (const match of matches) {
      try {
        const target = path.resolve(root, match);
        await this.validateComponents(root, target, false);
        const info = await fs.lstat(target);
        if (info.isFile() && !info.isSymbolicLink()) safe.push(match);
      } catch { /* never return a symlinked or escaped result */ }
    }
    return safe;
  }

  async searchFiles(args: { workspace_path: string; pattern: string; exclude?: string[] }): Promise<FileOperationResult> {
    try {
      const root = await this.assertWorkspace(args.workspace_path);
      const files = await this.globSafe(root, args.pattern, args.exclude || ["node_modules/**", ".git/**", "dist/**", "build/**"]);
      return { success: true, data: { pattern: args.pattern, workspace: root, files, count: files.length } };
    } catch (error) { return { success: false, error: `Failed to search files: ${String(error)}` }; }
  }

  async grepFiles(args: { workspace_path: string; pattern: string; file_pattern?: string; case_sensitive?: boolean; max_results?: number }): Promise<FileOperationResult> {
    try {
      const root = await this.assertWorkspace(args.workspace_path);
      if (typeof args.pattern !== "string" || args.pattern.length > 1000) throw new Error("Search expression must be a string up to 1000 characters");
      const files = await this.globSafe(root, args.file_pattern || "**/*", ["node_modules/**", ".git/**", "dist/**", "build/**", "*.min.js"]);
      const regex = new RegExp(args.pattern, args.case_sensitive ? "g" : "gi");
      const matches: any[] = [];
      const maxResults = Math.max(1, Math.min(1000, Math.trunc(args.max_results || 100)));
      for (const file of files) {
        if (matches.length >= maxResults) break;
        try {
          const target = path.resolve(root, file);
          const content = await this.readSafe(root, target);
          const lines = content.split("\n");
          for (let index = 0; index < lines.length && matches.length < maxResults; index++) {
            if (regex.test(lines[index])) matches.push({ file, line: index + 1, content: lines[index].trim() });
            regex.lastIndex = 0;
          }
        } catch { /* ignore unreadable or non-text files */ }
      }
      return { success: true, data: { pattern: args.pattern, workspace: root, matches, count: matches.length, truncated: matches.length >= maxResults } };
    } catch (error) { return { success: false, error: `Failed to grep files: ${String(error)}` }; }
  }
}
