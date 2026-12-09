import assert from "node:assert/strict";
import test from "node:test";
import { acceptLexical } from "./textmate-coverage.mjs";

const run = { id: "current", inputHash: "sources" };
const lexicalQuery = { fixture: "sample", id: "word", method: "textmate", file: "sample.xe", step: 0 };
const cases = { sample: { hash: "fixture", fixture: { steps: [{ file: "sample.xe", lexical: [lexicalQuery] }] } } };
const lexical = { runId: run.id, inputHash: run.inputHash, layer: "lexical", grammarHash: "grammar",
  fixtureHashes: { sample: "fixture" }, queries: [lexicalQuery], observation: '{"sample#word":null}' };

test("scope results bind the exact grammar and every fixture, including executed checks without a match", () => {
  assert.deepEqual(acceptLexical(lexical, cases, run, "grammar"), { "sample#word": null });
  for (const changed of [
    { grammarHash: "old" }, { fixtureHashes: {} }, { queries: [{ ...lexicalQuery, id: "different" }] },
    { observation: "{}" }, { runId: "old" }, { inputHash: "old" }, { layer: "managed" },
  ]) assert.throws(() => acceptLexical({ ...lexical, ...changed }, cases, run, "grammar"));
});
