import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { coreModule, editorCatalog, fixtures, read, root } from "./xenon-contracts.mjs";
import { evaluateEditor } from "./feature-coverage.mjs";
import { checkEditorContract } from "./editor-rules.mjs";

const { evaluate } = await coreModule("feature-coverage.mjs");
const { expandLayerBindings } = await coreModule("coverage-layers.mjs");
const { fixtureSites } = await coreModule("fixture-sites.mjs");

test("missing editor evidence and a broken shared contract cannot pass editor validation", () => {
  const name = "struct-construction-services";
  const selected = row => row.fixture === name && row.query === "completion" && row.capability === "completion";
  const { contracts, features } = editorCatalog();
  const core = read(join(root, "engineering/language-service-contracts.json"));
  const wire = expandLayerBindings(core).find(c => c.layer === "lsp" && selected(c));
  const editor = contracts.find(c => c.layer === "editor" && selected(c));
  assert.deepEqual(editor.assertions, wire.assertions);
  const original = features.find(f => f.id === "structs");
  const feature = { ...original, anchors: original.anchors.filter(a => a.fixture === name),
    requiredAssertions: original.requiredAssertions.filter(selected) };
  const fixture = read(join(fixtures, name + ".fixture.json"));
  const snapshot = read(join(fixtures, name + ".snapshot.json"));
  for (const step of fixture.steps)
    step.queries = step.queries.filter(q => q.id === editor.query || feature.anchors.some(a => a.query === q.id));
  const cases = { [name]: { fixture } };
  const managed = { [name]: snapshot }, observation = { [name]: { completion: snapshot.completion } };
  const cell = (catalog, external) => evaluateEditor([feature], cases, managed, catalog, external).structs.completion;
  assert.equal(cell([editor], { editor: observation }).state, "PASS");
  assert.equal(cell([editor], { lsp: observation }).state, "NOT_RUN");
  assert.equal(cell([], { editor: observation }).state, "MISSING");

  const language = { ...feature, requiredAssertions: feature.requiredAssertions.map(a => ({ ...a, layer: "lsp" })) };
  const binding = () => evaluate([language], cases, managed, [wire], { lsp: observation }).structs.completion.evidence[0];
  assert.equal(binding().state, "PASS");
  // Apply the same incompatible expected signature in both consumers of the public contract.
  wire.assertions[0].detail = "Cell · unrelated signature";
  editor.assertions = wire.assertions;
  assert.equal(binding().state, "FAIL");
  assert.equal(cell([editor], { editor: observation }).state, "FAIL");
});

test("return-operand completion excludes snippet contributions only outside a suppressed caret", () => {
  const name = "completion-return-operand";
  const fixture = read(join(fixtures, name + ".fixture.json"));
  const snapshot = read(join(fixtures, name + ".snapshot.json"));
  const sites = fixtureSites(fixture);
  const { contracts, features } = editorCatalog();
  const locals = features.find(f => f.id === "locals");
  for (const query of ["complete-return-operand", "excluded-ordinary", "restored-ordinary"]) {
    const contract = contracts.find(c => c.layer === "editor" && c.fixture === name && c.query === query);
    const entry = sites.get(query);
    const anchors = locals.anchors.filter(a => a.fixture === name && entry.sharesSource(sites.get(a.query))).map(a =>
      ({ ...snapshot[a.query], ...sites.get(a.query).tokenSite(snapshot[a.query]) }));
    const actual = structuredClone(snapshot[query]);
    const check = () => checkEditorContract(contract, { ...contract, actual, anchors,
      site: entry.site, source: entry.source, projected: false, queryAt: entry.query.at });
    assert.equal(check().state, "PASS");
    actual.items.push({ label: "namespace", kind: 15, insertTextFormat: 2, insertText: "namespace" });
    assert.equal(check().state, query === "excluded-ordinary" ? "FAIL" : "PASS");
    if (query === "restored-ordinary") {
      actual.items = [{ label: "answer", kind: 15, insertTextFormat: 2, insertText: "answer" }];
      assert.equal(check().state, "FAIL");
    }
    if (query === "complete-return-operand") {
      actual.items.push({ label: "namespace", kind: 14, detail: "keyword" });
      assert.equal(check().state, "FAIL");
    }
  }
});

test("editor completion applies the bound edit and filter even after accepting an incorrect snapshot", async t => {
  const name = "struct-construction-services", op = "completion";
  const { readSnapshot, updateSnapshot, verifySnapshots } = await coreModule("fixture-snapshots.mjs");
  const fixture = read(join(fixtures, name + ".fixture.json")), snapshot = read(join(fixtures, name + ".snapshot.json"));
  const { features, contracts } = editorCatalog();
  const c = contracts.find(row => row.feature === "structs" && row.fixture === name && row.query === op && row.layer === "editor");
  const f = features.find(f => f.id === c.feature);
  const feature = { ...f, requiredAssertions: f.requiredAssertions.filter(b => b.fixture === name && b.query === op),
    anchors: f.anchors.filter(a => a.fixture === name) };
  const candidate = snapshot[op].items.find(item => item.label === "Cell");
  const range = (begin, end) => ({ start: { line: 2, character: begin }, end: { line: 2, character: end } });
  const full = range(17, 21), prefix = range(17, 17);
  const cases = { [name]: { fixture } }, managed = { [name]: snapshot };
  function state(completion) {
    return evaluateEditor([feature], cases, managed, [c], { editor: { [name]: { completion } } }).structs.completion.state;
  }
  const completion = (properties, defaults) => ({ items: [{ ...candidate, ...properties }], isIncomplete: false,
    ...(defaults && { itemDefaults: defaults }) });
  for (const [expected, item, defaults] of [
    ["PASS", {}], ["FAIL", { insertText: "Other" }], ["FAIL", { filterText: "Other" }],
    ["PASS", { textEdit: { insert: prefix, replace: full, newText: "Cell" } }],
    ["FAIL", { textEdit: { insert: full, replace: full, newText: "Cell" } }],
    ["FAIL", { textEdit: { insert: prefix, replace: range(17, 22), newText: "Cell" } }],
    ["FAIL", { textEdit: { range: range(16, 21), newText: "Cell" } }],
    ["FAIL", { additionalTextEdits: [{ range: prefix, newText: "Other" }] }],
    ["FAIL", { command: { title: "Edit", command: "editor.action.clipboardCutAction" } }],
    ["FAIL", { textEditText: "Other" }, { editRange: full }],
    ["PASS", { insertText: "ignored", textEdit: { newText: "Cell", range: full } }],
    ["PASS", { textEditText: "Cell" }, { editRange: { insert: prefix, replace: full } }],
    ["FAIL", { kind: 15, insertTextFormat: 2 }],
  ]) assert.equal(state(completion(item, defaults)), expected, JSON.stringify(item));
  const directory = mkdtempSync(join(tmpdir(), "xenon-editor-approved-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "fixture.snapshot.json");
  const wrong = JSON.stringify(completion({ textEdit: { range: full, newText: "Other" } }));
  updateSnapshot(file, wrong, undefined);
  const approved = readSnapshot(file);
  assert.deepEqual(verifySnapshots([name], { [name]: approved }, { [name]: wrong }), []);
  assert.equal(state(JSON.parse(approved)), "FAIL");
});

test("a new lexical exception cannot remove a feature's reviewed highlighting obligation", () => {
  const grammar = read(new URL("./textmate-contracts.json", import.meta.url));
  const feature = "structs";
  grammar.notApplicable[feature] = "Proposed scope exception without independent approval.";
  grammar.obligations = grammar.obligations.filter(row => row.feature !== feature);
  grammar.contracts = grammar.contracts.filter(row => row.feature !== feature);
  assert.throws(() => editorCatalog(grammar), /Unreviewed applicability change for structs\/lexical/);
});
