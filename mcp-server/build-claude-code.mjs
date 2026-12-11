// Isolated production resources for Claude Code; historical prototype output stays intact.
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isBuiltin } from "node:module";
const root = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(root, "claude-dist");
await mkdir(out, { recursive: true });
for (const name of ["claudeCodeHost", "claudeCodeMcpProxy", "index"]) {
  const outfile = path.join(out, `${name}.mjs`);
  const result = await build({ entryPoints: [path.join(root, "src", `${name}.ts`)], outfile, bundle: true, platform: "node", target: "node22", format: "esm", legalComments: "none", metafile: true });
  if (spawnSync(process.execPath, ["--check", outfile]).status !== 0) throw new Error(`Invalid Claude Code bundle: ${name}`);
  for (const output of Object.values(result.metafile.outputs)) for (const dependency of output.imports) if (dependency.external && !isBuiltin(dependency.path)) throw new Error(`Unbundled dependency: ${dependency.path}`);
  await writeFile(`${outfile}.meta.json`, JSON.stringify(result.metafile, null, 2));
}
console.log("Built and checked independent Claude Code host, permission proxy and MCP server");
