import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const checkout = process.env.XENON_COMPILER_ROOT ?? process.argv[2];
if (!checkout) throw Error("Specify the tested Xenon checkout with XENON_COMPILER_ROOT or the first CLI argument");
export const root = resolve(checkout, "xenon");
export const fixtures = join(root, "tests/Xenon.LanguageServer.Tests/Fixtures");
export const read = path => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
export const coreModule = name => import(pathToFileURL(join(root, "engineering", name)).href);
const { checkApplicability } = await coreModule("feature-coverage.mjs");
const { expandLayerBindings } = await coreModule("coverage-layers.mjs");

const { fingerprintInputs } = await coreModule("coverage-run.mjs");
const editorEngineering = dirname(fileURLToPath(import.meta.url));
const coreContractFiles = ["language-feature-registry.json", "language-service-contracts.json", "fixture-sites.mjs",
  "feature-coverage.mjs", "coverage-layers.mjs", "semantic-contracts.mjs", "callable-coverage-rules.mjs",
  "call-and-diagnostic-rules.mjs", "project-service-rules.mjs", "completion-edits.mjs"];
const editorContractFiles = ["textmate-contracts.json", "textmate-applicability.json", "textmate-fixtures.json", "xenon-contracts.mjs", "editor-rules.mjs",
  "feature-coverage.mjs", "textmate-coverage.mjs"];

export function catalogFingerprint(compilerDirectory = join(root, "engineering"), editorDirectory = editorEngineering) {
  return fingerprintInputs([...coreContractFiles.map(name => ["compiler/" + name, join(compilerDirectory, name)]),
    ...editorContractFiles.map(name => ["editor/" + name, join(editorDirectory, name)])], { scope: "editor-contracts" });
}

export function editorCatalog(grammar = read(new URL("./textmate-contracts.json", import.meta.url))) {
  const registry = read(join(root, "engineering/language-feature-registry.json")).features;
  const shared = expandLayerBindings(read(join(root, "engineering/language-service-contracts.json")));
  const reviewedExceptions = read(new URL("./textmate-applicability.json", import.meta.url));
  checkApplicability(reviewedExceptions, Object.entries(grammar.notApplicable).map(([id, reason]) =>
    ({ id, notApplicable: { lexical: reason } })));
  // Every public protocol behavior has an independently executed editor obligation.
  const contracts = shared.filter(row => row.layer === "lsp").map(row => ({ ...row, layer: "editor",
    assertions: row.assertions.map(a => a.kind === "wireRenameRejected" ? { ...a, kind: "editorRenameRejected" } : a) }));
  const features = registry.map(f => ({ ...f,
    notApplicable: { ...f.notApplicable, ...(grammar.notApplicable[f.id] ? { lexical: grammar.notApplicable[f.id] } : {}) },
    requiredAssertions: [...expandLayerBindings(f.requiredAssertions, "required assertion")
      .filter(row => row.layer === "lsp").map(row => ({ ...row, layer: "editor" })),
      ...grammar.obligations.filter(row => row.feature === f.id).map(({ feature, ...binding }) => binding)],
  }));
  if (Object.keys(grammar.notApplicable).some(id => !features.some(feature => feature.id === id)) ||
      grammar.obligations.some(row => !features.some(feature => feature.id === row.feature)))
    throw Error("Unknown feature in TextMate obligations");
  return { features, contracts: [...contracts, ...grammar.contracts] };
}
