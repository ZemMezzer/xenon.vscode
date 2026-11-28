import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { loadWASM, OnigScanner, OnigString } from "vscode-oniguruma";
import { parseRawGrammar, Registry } from "vscode-textmate";

const require = createRequire(import.meta.url);
const wasm = readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm"));
const registry = new Registry({
  onigLib: loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength)).then(() => ({
    createOnigScanner: (patterns: string[]) => new OnigScanner(patterns),
    createOnigString: (text: string) => new OnigString(text)
  })),
  loadGrammar: async () => parseRawGrammar(readFileSync("syntaxes/xenon.tmLanguage.json", "utf8"), "xenon.json")
});
const grammar = registry.loadGrammar("source.xenon");

test("qualified namespaces keep namespace scopes before semantic analysis", async () => {
  const loaded = await grammar;
  assert.ok(loaded);
  for (const source of ["namespace Doom.Core;", "namespace Doom.Core.Images;", "namespace doom . core;"]) {
    const tokens = loaded.tokenizeLine(source).tokens;
    for (const part of source.match(/[A-Za-z_][A-Za-z0-9_]*/g)!.slice(1)) {
      const offset = source.indexOf(part);
      const token = tokens.find(token => token.startIndex <= offset && offset < token.endIndex);
      assert.ok(token?.scopes.includes("entity.name.namespace.xenon"), part);
      assert.ok(!token.scopes.some(scope => scope.startsWith("entity.name.type")), part);
    }
    const next = loaded.tokenizeLine("Ptr* value;", loaded.tokenizeLine(source).ruleStack);
    assert.ok(next.tokens[0].scopes.some(scope => scope.startsWith("entity.name.type")));
  }
});

for (const [source, types, identifiers] of [
  ["Ptr* result", ["Ptr"], ["result"]],
  ["public struct Ptr", ["Ptr"], []],
  ["public interface IValue", ["IValue"], []],
  ["struct Storage<T>", ["Storage", "T"], []],
  ["readonly Ptr& reference", ["Ptr"], ["reference"]],
  ["ptr_type[] values", ["ptr_type"], ["values"]],
  ["Core.Ptr* result", ["Ptr"], ["result"]],
  ["public Ptr* Test(Ptr& reference)", ["Ptr"], ["Test", "reference"]],
  ["Storage<Ptr>* result", ["Storage", "Ptr"], ["result"]],
  ["Storage<Storage<Ptr>>* result", ["Storage", "Ptr"], ["result"]],
  ["Storage<ptr_type[]> result", ["Storage", "ptr_type"], ["result"]],
  ["shared<Storage<Ptr>> result", ["Storage", "Ptr"], ["result"]],
  ["Storage<Ptr> result; int count", ["Storage", "Ptr"], ["result", "count"]]
] as const) {
  test(`hover signature types are tokenized: ${source}`, async () => {
    const loaded = await grammar;
    assert.ok(loaded);
    const tokens = loaded.tokenizeLine(source).tokens;
    for (const type of types) {
      const matches = tokens.filter(token => source.slice(token.startIndex, token.endIndex) === type);
      assert.ok(matches.length > 0, `missing token ${type}`);
      assert.ok(matches.every(token => token.scopes.some(scope => scope.startsWith("entity.name.type"))), type);
    }
    for (const identifier of identifiers) {
      const offset = source.indexOf(identifier);
      const token = tokens.find(token => token.startIndex <= offset && offset < token.endIndex);
      assert.ok(token);
      assert.ok(!token.scopes.some(scope => scope.startsWith("entity.name.type")), identifier);
    }
  });
}

test("type highlighting preserves keyword, comment and string scopes", async () => {
  const loaded = await grammar;
  assert.ok(loaded);
  for (const [source, word, scope] of [
    ["char value", "char", "storage.modifier.base-types.xenon"],
    ["shared<Ptr> result", "shared", "storage.modifier.type-forming.xenon"],
    ["Storage<int> value", "int", "storage.modifier.base-types.xenon"],
    ["// Ptr* result", "Ptr", "comment.line.double-slash.xenon"],
    ['"Ptr* result"', "Ptr", "string.quoted.double.xenon"]
  ]) {
    const offset = source.indexOf(word);
    const token = loaded.tokenizeLine(source).tokens.find(token => token.startIndex <= offset && offset < token.endIndex);
    assert.ok(token?.scopes.includes(scope), source);
    assert.ok(!token.scopes.some(value => value.startsWith("entity.name.type")), source);
  }
});

test("unfinished generics and comparisons do not consume following statements", async () => {
  const loaded = await grammar;
  assert.ok(loaded);
  for (const source of [
    "Storage<Ptr; int count", "Storage<Storage<Ptr>; int count",
    "A < B; int count", "shared<Ptr; int count"
  ]) {
    const tokens = loaded.tokenizeLine(source).tokens;
    const offset = source.indexOf("int");
    const token = tokens.find(value => value.startIndex <= offset && offset < value.endIndex);
    assert.ok(token?.scopes.includes("storage.modifier.base-types.xenon"), source);
    const nextLine = loaded.tokenizeLine("return result;", loaded.tokenizeLine(source).ruleStack);
    assert.ok(nextLine.tokens[0].scopes.includes("storage.modifier.control.xenon"), source);
  }
});
