import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("lexical execution report identifies the grammar, input fixture and executed queries", t => {
  const dir = mkdtempSync(join(tmpdir(), "xenon-scope-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixture = "\ufeff" + JSON.stringify({ files: { "main.xe": "" }, steps: [
    { file: "main.xe" },
    { file: "main.xe", text: "// 🌒\r\n/*@decl*/namespace Space;" },
  ] });
  const output = join(dir, "scope.json");
  writeFileSync(join(dir, "probe.fixture.json"), fixture);
  const overlay = join(dir, "textmate.json");
  writeFileSync(overlay, JSON.stringify({ probe: [{ step: 1, file: "main.xe", checks: [{ id: "declaration", at: "decl" }] }] }));
  const runId = randomUUID();
  const inputHash = "b".repeat(64);
  const env = { ...process.env };
  delete env.XENON_FEATURE_RUN_ID;
  delete env.XENON_FEATURE_INPUT_HASH;
  function run(extra: NodeJS.ProcessEnv) {
    return spawnSync(process.execPath, ["scripts/check-feature-scopes.mjs", dir, output, overlay],
      { env: { ...env, ...extra }, encoding: "utf8" });
  }
  const raw = run({});
  assert.equal(raw.status, 0, raw.stderr);
  const observation = readFileSync(output, "utf8");
  assert.equal(JSON.parse(observation)["probe#declaration"].text, "namespace");
  assert.equal(JSON.parse(observation)["probe#declaration"].start, "// 🌒\r\n".length);
  const collection = run({ XENON_FEATURE_RUN_ID: runId, XENON_FEATURE_INPUT_HASH: inputHash });
  assert.equal(collection.status, 0, collection.stderr);
  const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
  assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), {
    runId, inputHash, layer: "lexical", fixtureHashes: { probe: hash(fixture) },
    grammarHash: hash(readFileSync("syntaxes/xenon.tmLanguage.json")),
    queries: [{ fixture: "probe", id: "declaration", method: "textmate", file: "main.xe", step: 1 }],
    observation,
  });
  const partial = run({ XENON_FEATURE_RUN_ID: runId });
  assert.notEqual(partial.status, 0);
  assert.match(partial.stderr, /XENON_FEATURE_INPUT_HASH/);
});
