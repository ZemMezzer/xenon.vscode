import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { loadWASM, OnigScanner, OnigString } = require("vscode-oniguruma");
const { INITIAL, Registry, parseRawGrammar } = require("vscode-textmate");
const [fixtures, output] = process.argv.slice(2);
if (!fixtures || !output) throw new Error("Expected a fixture directory and result file.");
const wasm = readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm"));
await loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
const grammarPath = new URL("../syntaxes/xenon.tmLanguage.json", import.meta.url);
const registry = new Registry({
  onigLib: Promise.resolve({ createOnigScanner: p => new OnigScanner(p), createOnigString: t => new OnigString(t) }),
  loadGrammar: async () => parseRawGrammar(readFileSync(grammarPath, "utf8"), "xenon.json"),
});
const grammar = await registry.loadGrammar("source.xenon");
const results = {};
for (const file of readdirSync(fixtures).filter(f => f.endsWith(".fixture.json")).sort()) {
  const fixture = JSON.parse(readFileSync(join(fixtures, file), "utf8").replace(/^\uFEFF/, ""));
  const files = { ...fixture.files };
  for (const step of fixture.steps) {
    if (step.text !== undefined) files[step.file] = step.text;
    if (!step.lexical?.length) continue;
    const anchors = new Map();
    let removed = 0;
    const source = files[step.file].replace(/\/\*@([\w.-]+)\*\//g, (match, id, offset) => {
      if (anchors.has(id)) throw new Error(`Duplicate marker ${id} in ${file}`);
      anchors.set(id, offset - removed);
      removed += match.length;
      return "";
    });
    for (const check of step.lexical) {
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
        results[file.slice(0, -".fixture.json".length) + "#" + check.id] = token && {
          text: lines[line].slice(token.startIndex, token.endIndex), scopes: token.scopes,
        };
      }
    }
  }
}
writeFileSync(output, JSON.stringify(results));
registry.dispose();
