import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { catalogFingerprint, editorCatalog, read, root } from "./xenon-contracts.mjs";
import { editorCounts, editorLayer, editorMethods } from "./feature-coverage.mjs";

const key = (id, op, row) => [id, op, row.layer, row.fixture, row.query].join("/");
const same = (left, right) => Array.isArray(left) && new Set(left).size === left.length &&
  isDeepStrictEqual([...left].sort(), [...right].sort());

export function verifyEditorReport(report, start, id) {
  const { run } = report;
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) || run?.id !== id || run.scope !== "editor" ||
      run.state !== "PASS" || !Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(run.started)) ||
      Date.parse(run.started) < Date.parse(start) || Date.parse(run.started) > Date.now())
    throw Error("Missing, stale or unsuccessful editor coverage run");
  if (run.catalogHash !== catalogFingerprint()) throw Error("Editor contract inputs differ from this run");
  if (!same(Object.keys(run.layers ?? {}), ["managed", "lexical", "editor"])) throw Error("Unexpected editor producer inventory");
  for (const [layer, producer] of Object.entries(run.layers))
    if (producer.layer !== layer || producer.state !== "PASS" || !/^[a-f0-9]{64}$/.test(producer.inputHash))
      throw Error("Missing current evidence for " + layer);

  const { features, contracts } = editorCatalog();
  const implemented = new Map();
  for (const c of contracts) {
    const name = key(c.feature, c.capability, c);
    if (implemented.has(name)) throw Error("Duplicate editor contract " + name);
    implemented.set(name, c.assertions.map(a => a.id));
  }
  const capabilities = [...new Set(Object.values(editorMethods))];
  if (!same(Object.keys(report.features ?? {}), features.map(f => f.id))) throw Error("Incomplete editor feature inventory");
  for (const f of features) {
    const row = report.features[f.id];
    if (!same(Object.keys(row), capabilities)) throw Error("Incomplete editor row " + f.id);
    for (const op of capabilities) {
      const cell = row[op];
      const required = f.requiredAssertions.filter(a => a.capability === op);
      if (!Array.isArray(cell?.evidence) || cell.evidence.length !== required.length)
        throw Error("Missing editor evidence for " + f.id + "/" + op);
      if (Object.hasOwn(f.notApplicable, op)) {
        if (cell.requirement !== "NOT_APPLICABLE" || cell.state !== "NOT_APPLICABLE" ||
            cell.reason !== f.notApplicable[op] || required.length) throw Error("Invalid editor exception " + f.id + "/" + op);
        continue;
      }
      if (!required.length || cell.requirement !== "Required" || cell.state !== "PASS")
        throw Error("Unexecuted editor cell " + f.id + "/" + op);
      for (const binding of required) {
        const name = key(f.id, op, binding), ids = implemented.get(name);
        const actual = cell.evidence.find(e => key(f.id, op, e) === name);
        if (!ids || !same(binding.ids, ids) || !implemented.delete(name) || binding.layer !== editorLayer(op) ||
            actual?.state !== "PASS" || actual.check !== binding.fixture + "#" + binding.query ||
            !Array.isArray(actual.assertions) || !same(actual.assertions.map(a => a.id), ids) ||
            actual.assertions.some(a => a.state !== "PASS" || a.message !== name + "/" + a.id + ": Matched"))
          throw Error("Missing or incorrect editor assertion " + name);
      }
    }
  }
  if (implemented.size || !isDeepStrictEqual(report.counts, editorCounts(report.features)) || !report.counts.PASS)
    throw Error("Editor coverage inventory or totals differ");
  return { id, counts: report.counts };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [checkout, report, start, id] = process.argv.slice(2);
  if (!checkout || resolve(checkout, "xenon") !== root || !report)
    throw Error("Usage: node engineering/check-editor-report.mjs <compiler-checkout> <report.json> <gate-start> <run-uuid>");
  console.log(JSON.stringify(verifyEditorReport(read(report), start, id)));
}
