import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { loadWASM, OnigScanner, OnigString } = require("vscode-oniguruma");
const { INITIAL, Registry, parseRawGrammar } = require("vscode-textmate");
const [fixtures, output, overlayPath = new URL("../engineering/textmate-fixtures.json", import.meta.url)] = process.argv.slice(2);
if (!fixtures || !output) throw new Error("Expected a fixture directory and result file.");
const { XENON_FEATURE_RUN_ID: runId, XENON_FEATURE_INPUT_HASH: inputHash } = process.env;
const executionReport = runId !== undefined || inputHash !== undefined;
if (executionReport && (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(runId) ||
    !/^[a-f0-9]{64}$/.test(inputHash)))
  throw new Error("A collection run requires a UUID XENON_FEATURE_RUN_ID and SHA-256 XENON_FEATURE_INPUT_HASH.");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const wasm = readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm"));
await loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
const grammarPath = new URL("../syntaxes/xenon.tmLanguage.json", import.meta.url);
const grammarBytes = readFileSync(grammarPath);
const registry = new Registry({
  onigLib: Promise.resolve({ createOnigScanner: p => new OnigScanner(p), createOnigString: t => new OnigString(t) }),
  loadGrammar: async () => parseRawGrammar(grammarBytes.toString("utf8"), "xenon.json"),
});
const grammar = await registry.loadGrammar("source.xenon");
const overlays = JSON.parse(readFileSync(overlayPath, "utf8"));
const results = {};
const fixtureHashes = Object.create(null);
const queries = [];
for (const file of readdirSync(fixtures).filter(f => f.endsWith(".fixture.json")).sort()) {
  const name = file.slice(0, -".fixture.json".length);
  const bytes = readFileSync(join(fixtures, file));
  const fixture = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  if (executionReport) fixtureHashes[name] = sha256(bytes);
  const files = { ...fixture.files };
  for (const [index, step] of fixture.steps.entries()) {
    if (step.text !== undefined) files[step.file] = step.text;
    const overlay = (overlays[name] ?? []).find(row => row.step === index);
    if (!overlay) continue;
    if (overlay.file !== step.file) throw Error("TextMate fixture step changed: " + name + "#" + index);
    const anchors = new Map();
    let removed = 0;
    const source = files[step.file].replace(/\/\*@([\w.-]+)\*\//g, (match, id, offset) => {
      if (anchors.has(id)) throw new Error(`Duplicate marker ${id} in ${file}`);
      anchors.set(id, offset - removed);
      removed += match.length;
      return "";
    });
    for (const check of overlay.checks) {
      if (!anchors.has(check.at)) throw new Error(`Missing marker ${file}#${check.at}`);
      const before = source.slice(0, anchors.get(check.at)).split(/\r\n|\r|\n/);
      const character = before.at(-1).length;
      const lines = source.split(/\r\n|\r|\n/);
      let state = INITIAL;
      for (let line = 0; line < before.length; line++) {
        const parsed = grammar.tokenizeLine(lines[line], state);
        state = parsed.ruleStack;
        if (line !== before.length - 1) continue;
        const token = parsed.tokens.find(t => t.startIndex <= character && character < t.endIndex);
        const key = name + "#" + check.id;
        if (Object.hasOwn(results, key)) throw new Error("Duplicate lexical query: " + key);
        results[key] = token ? {
          text: lines[line].slice(token.startIndex, token.endIndex), scopes: token.scopes,
          start: anchors.get(check.at) - character + token.startIndex,
        } : executionReport ? null : undefined;
        if (executionReport) queries.push({ fixture: name, id: check.id, method: "textmate", file: step.file, step: index });
      }
    }
  }
}
const observation = JSON.stringify(results);
writeFileSync(output, executionReport
  ? JSON.stringify({ runId, inputHash, layer: "lexical", fixtureHashes, grammarHash: sha256(grammarBytes), queries, observation })
  : observation);
registry.dispose();
