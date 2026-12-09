import assert from "node:assert/strict";
import test from "node:test";
import { checkEditorContract as checkContract, rules } from "./editor-rules.mjs";

const declaration = { uri: "main.xe", range: "1:5..1:10", offset: 32 };
const use = { uri: "main.xe", range: "6:8..6:13", offset: 94 };
const anchor = { ...declaration, spelling: "Value", tokenStart: 32, symbol: "~Value()", editorKind: "Destructor" };
const sites = { declaration, use };
const identity = { fixture: "lifecycle", feature: "destructors", layer: "editor", query: "members" };

function experiment(capability, assertion, actual) {
  const contract = { ...identity, capability, assertions: [{ id: "behavior", at: "declaration", ...assertion }] };
  const context = { ...identity, capability, actual, anchors: [anchor], queryAt: "declaration",
    projected: false, site: marker => sites[marker], source: " ".repeat(32) + "Value" };
  return { contract, context, check: () => checkContract(contract, context) };
}

test("refusing an indexer rename requires the host error and the same compiler signature", () => {
  const message = "The symbol has no safe user-editable identifier.";
  const symbol = "Result this[int key]";
  const response = { editorError: message };
  const data = experiment("rename", { kind: "editorRenameRejected", message, symbol }, response);
  data.context.anchors = [{ ...anchor, symbol }];
  assert.equal(data.check().state, "PASS");
  for (const other of [{ exception: "RenameException", message }, { wireError: { code: -32602, message } }]) {
    data.context.actual = other;
    assert.equal(data.check().state, "FAIL");
  }
  data.context.actual = response;
  data.context.anchors[0].symbol = "bool this[bool key]";
  assert.equal(data.check().state, "FAIL");
});

test("the right TextMate scope on another occurrence cannot confirm a compiler token", () => {
  const data = experiment("lexical", { kind: "lexical", text: "Value", scope: "entity.name.type.xenon" },
    { start: use.offset, text: "Value", scopes: ["source.xenon", "entity.name.type.xenon"] });
  assert.equal(data.check().state, "FAIL");
  data.context.actual.start = declaration.offset;
  assert.equal(data.check().state, "PASS");
});

test("constructor initializer offers exactly the two grammar keywords at a resolved delegation site", () => {
  const target = "Item(int n)";
  const keyword = label => ({ label, detail: "keyword", kind: 14 });
  const data = experiment("completion", { kind: "constructorInitializerKeywords", selected: target },
    { isIncomplete: false, items: ["this", "base"].map(keyword) });
  data.context.anchors = [{ ...anchor, symbol: target, nodes: ["ConstructorDeclaration"], tokenKind: "ThisKeyword" }];
  assert.equal(data.check().state, "PASS");
  const valid = data.context.actual.items;
  for (const items of [[valid[0]], [...valid, keyword("await")], [...valid, keyword("base")],
    [...valid, { label: "Item", kind: 22, detail: "Item · struct" }],
    [...valid, { ...keyword("await"), kind: 3 }], [valid[0], { ...valid[1], detail: "symbol" }]]) {
    data.context.actual.items = items;
    assert.equal(data.check().state, "FAIL");
  }
  data.context.actual.items = [...valid, { label: "snippet", kind: 15, insertTextFormat: 2 }];
  assert.equal(data.check().state, "PASS");
  data.context.anchors[0].nodes = ["CallExpression"];
  assert.equal(data.check().state, "FAIL");
});
test("documentation and directives use compiler trivia at the editor's precise source position", () => {
  const site = { uri: "lib.xe", offset: 30 }, marker = { uri: site.uri, offset: 5, range: "1:0..1:0" };
  const context = { queryAt: "directive", site: () => marker };
  const anchor = { trivia: { kind: "directive", start: 5, spelling: "#if" } };
  const a = { marker: "directive", trivia: "directive", text: "#if", scope: "keyword.control.directive.xenon" };
  const token = { text: "#if", start: 5, scopes: [a.scope] };
  assert.equal(rules.lexicalTrivia.fields.scope("source.xenon"), false);
  assert.ok(rules.lexicalTrivia.matches(a, token, site, anchor, context));
  assert.equal(rules.lexicalTrivia.matches(a, token, site, { trivia: { ...anchor.trivia, start: 30 } }, context), false);
});

test("a character delimiter scope must start the actual compiler character token", () => {
  const anchor = { offset: 2, tokenKind: "CharacterLiteralToken", spelling: "'🌒'" };
  const a = { quote: "'", scope: "string.quoted.single.xenon" };
  const actual = { start: 2, text: "'", scopes: [a.scope] };
  assert.ok(rules.literalDelimiter.matches(a, actual, {}, anchor));
  assert.equal(rules.literalDelimiter.matches(a, { ...actual, start: 5 }, {}, anchor), false);
  assert.equal(rules.literalDelimiter.matches(a, actual, {}, { ...anchor, tokenKind: "IdentifierToken" }), false);
});
