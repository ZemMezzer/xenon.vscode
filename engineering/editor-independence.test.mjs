import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const extension = fileURLToPath(new URL("../", import.meta.url));
function isolatedFiles(t, names) {
  const root = mkdtempSync(join(tmpdir(), "xenon-editor-inputs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of names) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(join(extension, name), path);
  }
  return root;
}

test("a changed TextMate grammar is rejected by the extension", t => {
  const grammar = "syntaxes/xenon.tmLanguage.json";
  const root = isolatedFiles(t, [grammar, "scripts/generate-grammar.mjs", "scripts/editor-vocabulary.json",
    "scripts/xenon.tmLanguage.template.json"]);
  const check = () => spawnSync(process.execPath, ["scripts/generate-grammar.mjs", "--check"], { cwd: root, encoding: "utf8" });
  assert.equal(check().status, 0);
  const path = join(root, grammar);
  const data = JSON.parse(readFileSync(path, "utf8"));
  data.scopeName = "source.broken";
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
  const invalid = check();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /TextMate grammar is stale/);
});

test("incompatible compiler vocabulary is rejected by the extension", t => {
  assert.ok(process.env.XENON_COMPILER_ROOT, "Set XENON_COMPILER_ROOT to the supported compiler checkout");
  const root = isolatedFiles(t, ["scripts/vocabulary.mjs", "scripts/editor-vocabulary.json"]);
  const check = () => spawnSync(process.execPath, ["scripts/vocabulary.mjs", "--check", resolve(process.env.XENON_COMPILER_ROOT)],
    { cwd: root, encoding: "utf8" });
  const valid = check();
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);
  const path = join(root, "scripts/editor-vocabulary.json");
  const data = JSON.parse(readFileSync(path, "utf8"));
  data.keywords.ControlKeyword.push("future-unknown-keyword");
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
  const invalid = check();
  assert.equal(invalid.status, 1, invalid.stdout + invalid.stderr);
  assert.match(invalid.stderr, /Compiler vocabulary differs/);
});

test("missing, duplicated and foreign Extension Host evidence is rejected", () => {
  const script = join(extension, "engineering/test-editor-hosts.ps1");
  const run = spawnSync("pwsh", ["-NoProfile", "-File", script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.error?.message ?? run.stderr);
});
