// Separate output directory: prototype builds do not replace release MCP bundles.
import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { spawnSync } from "node:child_process";
const root = path.dirname(fileURLToPath(import.meta.url));
await mkdir(path.join(root, "prototype-dist"), { recursive: true });
for (const name of ["claudeCodeHost", "claudeCodeMcpProxy", "index"]) {
  const outfile = path.join(root, "prototype-dist", `${name}.mjs`);
  await build({ entryPoints: [path.join(root, "src", `${name}.ts`)], outfile, bundle: true, platform: "node", target: "node22", format: "esm", legalComments: "none" });
  if (spawnSync(process.execPath, ["--check", outfile]).status !== 0) throw new Error(`Invalid prototype bundle: ${name}`);
}
console.log("Built isolated Claude Code prototype host, gate and MCP tools");
