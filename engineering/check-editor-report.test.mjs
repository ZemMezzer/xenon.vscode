import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { catalogFingerprint, editorCatalog } from "./xenon-contracts.mjs";
import { verifyEditorReport } from "./check-editor-report.mjs";
import { editorCounts, editorMethods } from "./feature-coverage.mjs";

test("editor report gate rejects missing and foreign assertions even when the aggregate stays green", () => {
  const { features, contracts } = editorCatalog();
  const id = randomUUID(), start = new Date().toISOString();
  const report = { run: { id, scope: "editor", catalogHash: catalogFingerprint(), state: "PASS", started: start, layers: {} }, features: {} };
  for (const layer of ["managed", "lexical", "editor"])
    report.run.layers[layer] = { layer, state: "PASS", inputHash: "a".repeat(64) };
  for (const f of features) {
    const row = report.features[f.id] = {};
    for (const op of new Set(Object.values(editorMethods))) {
      const reason = f.notApplicable[op];
      row[op] = reason ? { requirement: "NOT_APPLICABLE", state: "NOT_APPLICABLE", reason, evidence: [] } :
        { requirement: "Required", state: "PASS", evidence: [] };
    }
  }
  for (const { feature, capability, layer, fixture, query, assertions } of contracts) {
    const label = [feature, capability, layer, fixture, query].join("/");
    report.features[feature][capability].evidence.push({ layer, fixture, query, state: "PASS", check: fixture + "#" + query,
      assertions: assertions.map(({ id }) => ({ id, state: "PASS", message: label + "/" + id + ": Matched" })) });
  }
  report.counts = editorCounts(report.features);
  assert.equal(verifyEditorReport(report, start, id).id, id);
  for (const mutate of [
    r => { r.run.catalogHash = "0".repeat(64); }, r => { r.run.scope = "core"; }, r => { r.run.started = "2000-01-01"; }, r => { r.run.id = randomUUID(); },
    r => { delete r.run.layers.lexical; }, r => { r.run.layers.editor.state = "NOT_RUN"; },
    r => { delete r.features.structs; }, r => { delete r.features.structs.lexical; },
    r => { r.features.structs.lexical.evidence.pop(); }, r => { r.features.structs.hover.evidence[0].assertions.pop(); },
    r => { r.features.structs.hover.evidence[0].assertions[0].state = "NOT_RUN"; },
    r => { r.features.structs.hover.evidence[0].assertions[0].message = "another feature: Matched"; },
    r => { r.features.structs.hover.evidence[0].layer = "lsp"; }, r => { r.counts.PASS++; },
  ]) {
    const changed = structuredClone(report);
    mutate(changed);
    assert.throws(() => verifyEditorReport(changed, start, id), undefined, mutate.toString());
  }
});

test("editing a scope predicate without changing its assertion ID invalidates the catalog fingerprint", t => {
  const temp = mkdtempSync(join(tmpdir(), "xenon-editor-catalog-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  cpSync(new URL(".", import.meta.url), temp, { recursive: true });
  const file = join(temp, "textmate-contracts.json");
  const grammar = JSON.parse(readFileSync(file, "utf8"));
  const before = catalogFingerprint(undefined, temp);
  const assertion = grammar.contracts[0].assertions[0];
  assertion.scope += ".incompatible";
  writeFileSync(file, JSON.stringify(grammar, null, 2) + "\n");
  assert.notEqual(catalogFingerprint(undefined, temp), before);
});
