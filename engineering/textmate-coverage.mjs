import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { coreModule, fixtures, read } from "./xenon-contracts.mjs";

const { collectLayer, checkEnvelope, digest, fingerprintInputs } = await coreModule("coverage-run.mjs");

export function scopeFixtures(cases) {
  const overlays = read(new URL("./textmate-fixtures.json", import.meta.url));
  const result = structuredClone(cases);
  for (const [name, rows] of Object.entries(overlays)) {
    const steps = result[name]?.fixture.steps;
    if (!steps || !rows.length) throw Error("Unknown or empty TextMate fixture " + name);
    for (const row of rows) {
      const step = steps[row.step];
      if (!step || step.file !== row.file || step.lexical || !row.checks.length)
        throw Error("Invalid TextMate step " + name + "#" + row.step);
      step.lexical = row.checks;
      step.queries.push(...row.checks.map(q => ({ ...q, method: "textmate" })));
    }
  }
  return result;
}

export function acceptLexical(envelope, cases, current, grammarHash) {
  const names = Object.keys(cases).sort();
  const hashes = Object.fromEntries(names.map(name => [name, cases[name].hash]));
  if (!isDeepStrictEqual(envelope?.fixtureHashes, hashes) || envelope.grammarHash !== grammarHash)
    throw Error("TextMate fixture or grammar fingerprint mismatch");
  const queries = names.flatMap(fixture => cases[fixture].fixture.steps.flatMap((step, index) =>
    (step.lexical ?? []).map(q => ({ fixture, id: q.id, method: "textmate", file: step.file, step: index }))));
  return checkEnvelope(envelope, current, "lexical", queries, "TextMate", query => query.fixture + "#" + query.id);
}

export function lexicalFingerprint(extension) {
  const files = ["package.json", "package-lock.json", "scripts/check-feature-scopes.mjs",
    "engineering/textmate-coverage.mjs", "engineering/textmate-fixtures.json",
    "syntaxes/xenon.tmLanguage.json", "node_modules/vscode-textmate", "node_modules/vscode-oniguruma"];
  return fingerprintInputs([...files.map(name => [name, join(extension, name)]), ["fixtures", fixtures]],
    { layer: "lexical", node: process.version, platform: process.platform, architecture: process.arch });
}

export function collectScopes(extension, cases, execution, temp) {
  const output = join(temp, "scopes.json");
  return collectLayer("lexical", execution, () => lexicalFingerprint(extension), current => {
    const result = spawnSync(process.execPath, [join(extension, "scripts/check-feature-scopes.mjs"), fixtures, output],
      { cwd: extension, stdio: "inherit", windowsHide: true, env: { ...process.env,
        XENON_FEATURE_RUN_ID: current.id, XENON_FEATURE_INPUT_HASH: current.inputHash } });
    return result.status === 0;
  }, current => acceptLexical(read(output), cases, current,
    digest(readFileSync(join(extension, "syntaxes/xenon.tmLanguage.json")))));
}
