import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

const { editorDiagnostics } = require(join(process.cwd(), "test/feature-coverage/diagnostics.cjs"));

test("editor diagnostics wait through a stale notification and a delayed VS Code collection update", async () => {
  const point = { line: 2, character: 9 };
  const current = [{ code: "XE0011", severity: 1, message: "invalid numeric suffix 'zzz'",
    source: "xenon", range: { start: point, end: { ...point, character: 12 } } }];
  let publicationReads = 0, editorReads = 0;
  const result = await editorDiagnostics(8, () => ++publicationReads === 1 ? { version: 7, diagnostics: [] } :
    { version: 8, diagnostics: current }, () => ++editorReads === 1 ? [] : current);
  assert.equal(result, current);
  assert.equal(publicationReads, 3);
  assert.equal(editorReads, 2);
});
