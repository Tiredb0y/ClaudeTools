import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = await mkdtemp(path.join(tmpdir(), "cloudtools-log-test-"));
// Set only this test process's app-data destination before importing the logger.
process.env.LOCALAPPDATA = root;
try {
  const { log, redactLogValue, LOG_PATH } = await import("./dist/agentBridge.mjs");
  const input = {
    error: "provider response fixture-error-secret",
    nested: [{ apiKey: "fixture-key-secret", password: "fixture-password-secret", message: "private conversation" }],
    stderr: "unstructured provider credential",
    output: "private output",
    count: 3,
    detail: "Bearer fixture-bearer-secret token=fixture-token-secret https://user:fixture-url-secret@example.test/",
  };
  const safe = redactLogValue(input);
  assert.equal(safe.error, "[REDACTED]");
  assert.equal(safe.nested[0].apiKey, "[REDACTED]");
  assert.equal(safe.count, 3, "safe diagnostic counts remain usable");
  assert.deepEqual(input.nested[0], { apiKey: "fixture-key-secret", password: "fixture-password-secret", message: "private conversation" }, "redaction never mutates caller data");
  log("WARN", "Fixture Bearer fixture-message-secret", input);
  const persisted = await readFile(LOG_PATH, "utf8");
  for (const secret of ["fixture-error-secret", "fixture-key-secret", "fixture-password-secret", "private conversation", "unstructured provider credential", "private output", "fixture-bearer-secret", "fixture-token-secret", "fixture-url-secret", "fixture-message-secret"]) {
    assert(!persisted.includes(secret), `Log leaked ${secret}`);
  }
  assert(persisted.includes('"count":3'));
  console.log("PASS bridge logger: nested error/message/credential/output redaction, bearer/key/URL text redaction, immutable caller data, and persisted log inspection");
} finally {
  await rm(root, { recursive: true, force: true });
}
