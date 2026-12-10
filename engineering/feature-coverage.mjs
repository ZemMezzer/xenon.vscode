import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { catalogFingerprint, coreModule, editorCatalog, fixtures, root } from "./xenon-contracts.mjs";
import { collectEditorCoverage, confirmEditorInputs } from "./editor-coverage.mjs";
import { checkEditorContract } from "./editor-rules.mjs";
import { collectScopes, lexicalFingerprint, scopeFixtures } from "./textmate-coverage.mjs";

const { evaluate, methods, activeSdkVersion, collectManagedFixtures, managedFingerprint } = await coreModule("feature-coverage.mjs");
const { confirmInputs, digest, writeRunReport } = await coreModule("coverage-run.mjs");
const extension = dirname(dirname(fileURLToPath(import.meta.url)));
const { compiler, ...semanticMethods } = methods;

export const editorMethods = { ...semanticMethods, textmate: "lexical" };
export const editorLayer = op => op === "lexical" ? "lexical" : "editor";

export function evaluateEditor(features, cases, anchors, contracts, observations) {
  return evaluate(features, cases, anchors, contracts, observations, {
    methods: editorMethods, acceptsLayer: (op, layer) => editorLayer(op) === layer,
    ignoreQuery: query => query.method === "compiler",
    validateQuery(query, key) {
      if (query.method === "textmate" && (!query.at || !query.text?.trim() || !query.scope?.trim() || query.scope === "source.xenon"))
        throw Error("Incomplete lexical assertion: " + key);
    },
    observation(layer, method, fixture, query, managed, external) {
      return layer === "lexical" ? external.lexical?.[fixture + "#" + query] : external.editor?.[fixture]?.[query];
    },
    checkContract: checkEditorContract,
    applyLayers(cells, combinedState) {
      for (const cell of Object.values(cells))
        if (cell.requirement === "Required") cell.state = combinedState(cell.evidence);
    },
  });
}

export function editorCounts(features) {
  const counts = { PASS: 0, FAIL: 0, MISSING: 0, NOT_RUN: 0, NOT_APPLICABLE: 0 };
  for (const row of Object.values(features)) for (const cell of Object.values(row)) {
    if (!Object.hasOwn(counts, cell.state)) throw Error("Unknown editor coverage state " + cell.state);
    counts[cell.state]++;
  }
  return counts;
}

function main() {
  const [checkout, report, id] = process.argv.slice(2);
  if (!checkout || resolve(checkout, "xenon") !== root || !report || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    throw Error("Usage: node engineering/feature-coverage.mjs <compiler-checkout> <report.json> <run-uuid>");
  const execution = { id, scope: "editor", started: new Date().toISOString(), state: "NOT_RUN", layers: {} };
  writeRunReport(report, { run: execution, features: {} });
  // Give the workspace, language server and editor assertions the same long path on Windows.
  const temp = mkdtempSync(join(realpathSync.native(tmpdir()), "xenon-editor-coverage-"));
  try {
    const source = {};
    for (const name of readdirSync(fixtures).filter(name => name.endsWith(".fixture.json")).sort()) {
      const bytes = readFileSync(join(fixtures, name));
      source[name.slice(0, -13)] = { fixture: JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, "")), hash: digest(bytes) };
    }
    if (!Object.keys(source).length) throw Error("No shared Xenon fixtures");
    execution.catalogHash = catalogFingerprint();
    const { features, contracts } = editorCatalog();
    const managedDir = join(temp, "anchors");
    mkdirSync(managedDir);
    const managed = collectManagedFixtures(root, source, execution, managedDir);
    const cases = scopeFixtures(source);
    const lexical = collectScopes(extension, cases, execution, temp);
    const args = { root, extension, execution, contracts, cases, temp };
    const editor = collectEditorCoverage(args);
    confirmEditorInputs(editor, args);
    confirmInputs(lexical, () => lexicalFingerprint(extension));
    confirmInputs(managed, () => managedFingerprint(root, activeSdkVersion(root)));
    const producers = [managed, lexical, editor];
    for (const { execution: producer } of producers) {
      execution.layers[producer.layer] = producer;
      if (producer.message) console.error(producer.layer + ": " + producer.message);
    }
    const rows = evaluateEditor(features, cases, managed.data?.results ?? {}, contracts,
      { lexical: lexical.data, editor: editor.data });
    if (catalogFingerprint() !== execution.catalogHash) throw Error("Editor contract inputs changed during validation");
    const counts = editorCounts(rows);
    const ok = producers.every(p => p.execution.state === "PASS") && counts.PASS > 0 && !counts.NOT_RUN && !counts.FAIL && !counts.MISSING;
    execution.state = ok ? "PASS" : "FAIL";
    writeRunReport(report, { run: execution, counts, features: rows });
    console.log("Editor coverage", counts);
    return ok;
  } catch (error) {
    execution.state = "FAIL";
    writeRunReport(report, { run: execution, error: error.message, features: {} });
    throw error;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main() ? 0 : 1;
