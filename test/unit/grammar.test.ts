import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { loadWASM, OnigScanner, OnigString } from "vscode-oniguruma";
import { INITIAL, parseRawGrammar, Registry } from "vscode-textmate";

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

test("base clauses highlight each base name and end before the body", async () => {
  const loaded = await grammar;
  assert.ok(loaded);
  const source = "struct Child : Parent, Reader { int Field; }";
  const tokens = loaded.tokenizeLine(source).tokens;
  const scopeAt = (offset: number) => tokens.find(t => t.startIndex <= offset && offset < t.endIndex)!.scopes;
  for (const type of ["Child", "Parent", "Reader"]) {
    assert.ok(scopeAt(source.indexOf(type)).includes("entity.name.type.xenon"));
  }
  assert.ok(!scopeAt(source.indexOf("Field")).includes("entity.name.type.xenon"));
  const unrelated = loaded.tokenizeLine("return flag ? first : alternate;");
  assert.ok(!unrelated.tokens.at(-2)?.scopes.includes("entity.name.type.xenon"));
});

test("allocation type names and function declarations retain distinct scopes", async () => {
  const loaded = await grammar;
  assert.ok(loaded);
  for (const target of ["Box", "Library.Box"]) {
    const source = `Box* Make() { return new ${target}(); }`;
    const tokens = loaded.tokenizeLine(source).tokens;
    const scopeAt = (offset: number) => tokens.find(t => t.startIndex <= offset && offset < t.endIndex)!.scopes;
    assert.ok(scopeAt(source.indexOf("Make")).includes("entity.name.function.xenon"));
    assert.ok(scopeAt(source.lastIndexOf("Box")).includes("entity.name.type.xenon"));
  }
});

const fixtureDir = "test/fixtures/snapshots";
for (const file of readdirSync(fixtureDir).filter(name => name.endsWith(".xe")).sort()) {
  test(`TextMate scope snapshot for ${file}`, async () => {
    const loaded = await grammar;
    assert.ok(loaded);
    let state = INITIAL;
    const actual: string[] = [];
    const lines = readFileSync(`${fixtureDir}/${file}`, "utf8").replace(/\r\n?/g, "\n").split("\n");
    for (const [lineNumber, line] of lines.entries()) {
      const result = loaded.tokenizeLine(line, state);
      state = result.ruleStack;
      for (const token of result.tokens) {
        const end = Math.min(line.length, token.endIndex);
        if (token.startIndex === end) continue;
        actual.push(`${lineNumber}:${token.startIndex}-${end} ${JSON.stringify(line.slice(token.startIndex, end))} | ${token.scopes.join(" ")}`);
      }
    }
    const expected = readFileSync(`${fixtureDir}/${file}.scopes.json`, "utf8");
    assert.deepEqual(actual, JSON.parse(expected));
  });
}

test("compiler keywords and fixed tokens have lexical scopes with the server stopped", async () => {
  const loaded = await grammar;
  assert.ok(loaded);
  const facts: { keywords: Record<string, string[]>; fixedTokens: Record<string, string> } =
    JSON.parse(readFileSync("scripts/editor-vocabulary.json", "utf8"));
  for (const word of Object.values(facts.keywords).flat()) {
    const tokens = loaded.tokenizeLine(word === "allocator" ? "allocator Heap {}" : word).tokens;
    assert.ok(tokens[0].scopes.some(scope => scope.startsWith("storage.modifier.")), word);
  }
  for (const spelling of Object.keys(facts.fixedTokens)) {
    const tokens = loaded.tokenizeLine(spelling).tokens;
    assert.equal(tokens.length, 1, spelling);
    assert.ok(tokens[0].scopes.some(scope => /^(keyword\.operator|punctuation\.)/.test(scope)), spelling);
  }
});

test("literals, supplementary letters, directives and contextual member names retain their lexical scopes", async () => {
  const loaded = await grammar;
  assert.ok(loaded);
  for (const [source, text, scope] of [
    ["namespace Мир.𐐀;", "Мир", "entity.name.namespace.xenon"],
    ["namespace Мир.𐐀;", "𐐀", "entity.name.namespace.xenon"],
    ["char c = '🌒';", "🌒", "string.quoted.single.xenon"],
    [String.raw`char c = '\n';`, String.raw`\n`, "constant.character.escape.xenon"],
    [String.raw`char c = '\q';`, String.raw`\q`, "invalid.illegal.escape.xenon"],
    ["#if XENON_DEBUG", "#if", "keyword.control.directive.xenon"],
    ["int __xenon_reserved;", "__xenon_reserved", "invalid.illegal.reserved.xenon"],
    ["public @Box(int n)", "Box", "entity.name.function.xenon"],
    ["~Box()", "Box", "entity.name.function.xenon"],
    ["public Box()", "Box", "entity.name.function.xenon"],
    ["int Next(this int x)", "this", "storage.modifier.declaration.xenon"],
  ]) {
    const at = source.indexOf(text);
    const token = loaded.tokenizeLine(source).tokens.find(t => t.startIndex <= at && at < t.endIndex);
    assert.ok(token?.scopes.includes(scope), source);
  }
  for (const number of ["42ul", "42UN", "0b101u", "0xFaL", "12.5d", "1E+3F", "2d"]) {
    const tokens = loaded.tokenizeLine("var n = " + number + ";").tokens;
    assert.ok(tokens.some(t => t.startIndex === 8 && t.endIndex === 8 + number.length &&
      t.scopes.some(scope => scope.startsWith("constant.numeric."))), number);
  }
});

test("contextual operations and reserved identifiers depend on their source context", async () => {
  const loaded = await grammar;
  assert.ok(loaded);
  function scopesAt(source: string, offset: number) {
    return loaded!.tokenizeLine(source).tokens.find(t => t.startIndex <= offset && offset < t.endIndex)!.scopes;
  }
  const { contextualOperations } = JSON.parse(readFileSync("scripts/editor-vocabulary.json", "utf8"));
  for (const name of contextualOperations as string[]) {
    const call = "return " + name + "(arg);";
    assert.ok(scopesAt(call, call.indexOf(name)).includes("storage.modifier.lifetime.xenon"), call);
    for (const source of ["int Apply(int " + name + ") { return " + name + "; }",
      "int " + name + "(int value)", "obj . " + name + "(1);", "ptr->" + name + "(1);"]) {
      for (const occurrence of source.matchAll(new RegExp(name, "g")))
        assert.ok(!scopesAt(source, occurrence.index!).includes("storage.modifier.lifetime.xenon"), source);
    }
  }
  for (const source of ["struct __xenon_bad {}", "namespace Demo.__xenon_bad;", "Box<__xenon_bad> x;"]) {
    assert.ok(scopesAt(source, source.indexOf("__xenon_bad")).includes("invalid.illegal.reserved.xenon"), source);
  }
  for (const [definition, name] of [
    ["Item resolve(Item x) { return x; }", "resolve"],
    ["Item* malloc(int n) { return null; }", "malloc"],
    ["Box<Item> reject(Item x) { return x; }", "reject"],
  ]) {
    assert.ok(scopesAt(definition, definition.indexOf(name)).includes("entity.name.function.xenon"), definition);
  }
});

test("multiline enum members, comments and following aliases retain their scopes", async () => {
  const loaded = await grammar;
  assert.ok(loaded);
  let stack = loaded.tokenizeLine("enum Color {").ruleStack;
  for (const [line, token, scope] of [
    ["  Red = 1,", "Red", "variable.other.enummember.xenon"],
    ["  // Blue,", "Blue", "comment.line.double-slash.xenon"],
    ["  Green", "Green", "variable.other.enummember.xenon"],
    ["}", "}", "punctuation.section.group.xenon"],
    ["using Shade = Color;", "Shade", "entity.name.alias.xenon"]
  ]) {
    const result = loaded.tokenizeLine(line, stack);
    const offset = line.indexOf(token);
    assert.ok(result.tokens.find(t => t.startIndex <= offset && offset < t.endIndex)?.scopes.includes(scope), line);
    stack = result.ruleStack;
  }
});

test("the type introducing positional fields is highlighted at expression sites", async () => {
  const loaded = await grammar;
  assert.ok(loaded);
  for (const [line, type] of [
    ["var value = Measure { 3 };", true], ["return Measure { 2 };", true],
    ["Use(Measure { 1 });", true], ["int Measure { get; }", false],
  ] as const) {
    const offset = line.indexOf("Measure");
    const token = loaded.tokenizeLine(line).tokens.find(t => t.startIndex <= offset && offset < t.endIndex);
    assert.equal(token?.scopes.includes("entity.name.type.xenon"), type, line);
  }
});

test("inferred local names have a declaration scope at both nested bindings and not at reads", async () => {
  const loaded = await grammar;
  assert.ok(loaded);
  const declaration = "variable.other.declaration.xenon";
  let stack = INITIAL;
  for (const [line, marks] of [
    ["var x = 1;", [true]],
    ["{ var /* keep the comment */ x = true; if (x) {} }", [true, false]],
    ["return x;", [false]],
    ["var", []],
    ["  x = 1;", [true]],
  ] as const) {
    const result = loaded.tokenizeLine(line, stack);
    const occurrences = [...line.matchAll(/\bx\b/g)];
    assert.deepEqual(occurrences.map(match => result.tokens.find(t =>
      t.startIndex <= match.index! && match.index! < t.endIndex)?.scopes.includes(declaration)), [...marks], line);
    stack = result.ruleStack;
  }
});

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
