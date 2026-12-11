import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { FileOperations } from "./dist/fileOperations.js";
import { ShellOperations } from "./dist/shellOperations.js";

const temp = await mkdtemp(path.join(tmpdir(), "cloudtools-mcp-security-"));
const workspace = path.join(temp, "workspace");
const sibling = path.join(temp, "workspace-evil");
const outside = path.join(temp, "outside");
await Promise.all([mkdir(workspace), mkdir(sibling), mkdir(outside)]);
await writeFile(path.join(workspace, "inside.txt"), "inside");
await writeFile(path.join(sibling, "secret.txt"), "sibling secret");
await writeFile(path.join(outside, "secret.txt"), "outside secret");
const files = new FileOperations(workspace);
const shells = new ShellOperations(workspace);
const request = (file_path, workspace_path = workspace) => ({ workspace_path, file_path });
const expectDenied = async (result) => assert.equal(result.success, false, JSON.stringify(result));

try {
  assert.equal((await files.readFile(request("inside.txt"))).data.content, "inside");
  await expectDenied(await files.readFile(request("../workspace-evil/secret.txt")));
  await expectDenied(await files.readFile(request(path.join(sibling, "secret.txt"))));
  if (process.platform === "win32") {
    await expectDenied(await files.readFile(request("..\\workspace-evil\\secret.txt")));
    await expectDenied(await files.writeFile({ ...request("nested/..\\..\\outside/created.txt"), content: "no" }));
    await expectDenied(await files.readFile(request("\\\\?\\" + path.join(outside, "secret.txt"))));
    await expectDenied(await files.readFile(request("\\\\localhost\\C$\\outside-secret.txt")));
  }
  await expectDenied(await files.readFile(request("secret.txt", sibling)));
  await expectDenied(await files.writeFile({ workspace_path: workspace, file_path: "../workspace-evil/new.txt", content: "no" }));
  await expectDenied(await files.listDirectory({ workspace_path: workspace, directory_path: "../workspace-evil" }));
  await expectDenied(await files.searchFiles({ workspace_path: workspace, pattern: "../**/*" }));
  await expectDenied(await files.grepFiles({ workspace_path: workspace, pattern: ".*", file_pattern: "../**/*" }));

  const created = await files.writeFile({ workspace_path: workspace, file_path: "nested/new.txt", content: "created" });
  assert.equal(created.success, true, JSON.stringify(created));
  assert.equal(await readFile(path.join(workspace, "nested", "new.txt"), "utf8"), "created");
  const edited = await files.editFile({ workspace_path: workspace, file_path: "inside.txt", edits: [{ oldText: "inside", newText: "updated" }] });
  assert.equal(edited.success, true, JSON.stringify(edited));
  assert.equal(await readFile(path.join(workspace, "inside.txt"), "utf8"), "updated");

  const globbed = await files.searchFiles({ workspace_path: workspace, pattern: "**/*.{txt,md}" });
  assert.equal(globbed.success, true, JSON.stringify(globbed));
  assert.deepEqual(globbed.data.files.map((file) => file.replace(/\\/g, "/")).sort(), ["inside.txt", "nested/new.txt"], "glob major update preserves recursive brace patterns");
  const excluded = await files.searchFiles({ workspace_path: workspace, pattern: "**/*.txt", exclude: ["nested/**"] });
  assert.deepEqual(excluded.data.files, ["inside.txt"], "ignore patterns remain effective");
  const matched = await files.grepFiles({ workspace_path: workspace, pattern: "UPDATED", file_pattern: "**/*.txt" });
  assert.equal(matched.success, true, JSON.stringify(matched));
  assert.equal(matched.data.count, 1, "grep still finds in-workspace text after dependency upgrade");

  const windowsCase = process.platform === "win32" ? workspace.toUpperCase() : workspace;
  const caseRead = await files.readFile(request("inside.txt", windowsCase));
  assert.equal(caseRead.success, true, JSON.stringify(caseRead));
  if (process.platform !== "win32") await expectDenied(await files.readFile(request("inside.txt", workspace.toUpperCase())));

  const mixedSeparators = process.platform === "win32" ? "nested\\..\\inside.txt" : "nested/../inside.txt";
  assert.equal((await files.readFile(request(mixedSeparators))).success, true);
  await expectDenied(await shells.executeCommand({ workspace_path: sibling, command: "echo forbidden" }));

  let symlinkCreated = false;
  try {
    await symlink(outside, path.join(workspace, "escape"), process.platform === "win32" ? "junction" : "dir");
    symlinkCreated = true;
  } catch (error) {
    if (process.platform !== "win32" || !["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) throw error;
    console.warn("SKIP junction escape test: Windows denied creating a test junction");
  }
  if (symlinkCreated) {
    await expectDenied(await files.readFile(request("escape/secret.txt")));
    await expectDenied(await files.writeFile({ workspace_path: workspace, file_path: "escape/created.txt", content: "no" }));
    await expectDenied(await files.deleteFile(request("escape/secret.txt")));
    await expectDenied(await files.editFile({ ...request("escape/secret.txt"), edits: [{ oldText: "outside", newText: "changed" }] }));
    const grepped = await files.grepFiles({ workspace_path: workspace, pattern: "outside secret", file_pattern: "**/*" });
    assert.equal(grepped.success, true, JSON.stringify(grepped));
    assert.equal(grepped.data.count, 0, "grep never reads through the junction");
    const listed = await files.listDirectory({ workspace_path: workspace, recursive: true });
    assert.equal(JSON.stringify(listed.data.items).includes("secret.txt"), false);
    const searched = await files.searchFiles({ workspace_path: workspace, pattern: "**/*secret.txt" });
    assert.equal(searched.data.files.includes("escape/secret.txt"), false);
  }

  const linkFile = path.join(workspace, "linked-secret.txt");
  try {
    await symlink(path.join(outside, "secret.txt"), linkFile, "file");
    await expectDenied(await files.readFile(request("linked-secret.txt")));
    await expectDenied(await files.writeFile({ workspace_path: workspace, file_path: "linked-secret.txt", content: "no" }));
    assert.equal(await readFile(path.join(outside, "secret.txt"), "utf8"), "outside secret");
    await symlink(path.join(outside, "missing.txt"), path.join(workspace, "dangling.txt"), "file");
    await expectDenied(await files.writeFile({ ...request("dangling.txt"), content: "no" }));
  } catch (error) {
    if (!["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) throw error;
    console.warn("SKIP file symlink escape test: platform denied creating a test symlink");
  }

  console.log("PASS MCP workspace containment and symlink regression tests");
} finally {
  await rm(temp, { recursive: true, force: true });
}
