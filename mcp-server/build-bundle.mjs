import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const outdir = path.join(root, "dist");
await mkdir(outdir, { recursive: true });
for (const [entry, outfile] of [["src/index.ts", "index.mjs"], ["src/agentBridge.ts", "agentBridge.mjs"], ["src/terminal.ts", "terminal.mjs"]]) {
  const result = await build({
    entryPoints: [path.join(root, entry)],
    outfile: path.join(outdir, outfile),
    bundle: true,
    platform: "node",
    target: "node20",
    format: "esm",
    packages: "bundle",
    metafile: true,
    sourcemap: false,
    legalComments: "none",
  });
  await writeFile(path.join(outdir, `${outfile}.meta.json`), JSON.stringify(result.metafile, null, 2));
  // Verify the emitted file, including source shebangs, before declaring success.
  const { spawnSync } = await import("node:child_process");
  const checked = spawnSync(process.execPath, ["--check", path.join(outdir, outfile)], { encoding: "utf8" });
  if (checked.status !== 0) throw new Error(checked.stderr || `Invalid bundle: ${outfile}`);
  const { isBuiltin } = await import("node:module");
  for (const output of Object.values(result.metafile.outputs)) {
    for (const dependency of output.imports) {
      if (dependency.external && !isBuiltin(dependency.path)) throw new Error(`Unbundled runtime dependency: ${dependency.path}`);
    }
  }
}
console.log(`Built and syntax-checked standalone MCP, Agent Bridge, and terminal bundles in ${outdir}`);
