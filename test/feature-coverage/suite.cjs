const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFile, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const vscode = require("vscode");
const { CompletionItemKind } = require("vscode-languageserver-protocol");
const { inlayHints, verifyHintAfterEdit } = require("./inlay-hints.cjs");

const position = point => point.line + ":" + point.character;

function documentSymbol(symbol) {
  return { name: symbol.name, kind: symbol.kind + 1, detail: symbol.detail,
    selectionRange: position(symbol.selectionRange.start) + ".." + position(symbol.selectionRange.end),
    children: symbol.children.map(documentSymbol) };
}

async function outline(document) {
  // VS Code registers providers asynchronously after the server initializes.
  const deadline = Date.now() + 20000;
  do {
    const symbols = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", document.uri);
    if (Array.isArray(symbols) && symbols.length) return symbols.map(documentSymbol);
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  return [];
}

async function completions(document, offset) {
  const deadline = Date.now() + 20000;
  do {
    const list = await vscode.commands.executeCommand("vscode.executeCompletionItemProvider", document.uri,
      document.positionAt(offset));
    if (list?.items.length) return {
      isIncomplete: list.isIncomplete,
      items: list.items.map(item => ({ label: typeof item.label === "string" ? item.label : item.label.label,
        kind: CompletionItemKind[vscode.CompletionItemKind[item.kind]], detail: item.detail })),
    };
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error("No editor completions for " + document.fileName + " at " + offset);
}

exports.run = async () => {
  const run = JSON.parse(await readFile(process.env.XENON_COVERAGE_JOURNAL, "utf8"));
  const extension = vscode.extensions.getExtension("zem.xenon");
  assert.ok(extension, "The Xenon extension must be installed in the development host");
  await extension.activate();
  const records = [];
  for (const plan of run.plans) {
    const file = join(run.workspace, plan.fixture, plan.file);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    assert.equal(document.languageId, "xenon");
    const sourceHash = createHash("sha256").update(document.getText()).digest("hex");
    assert.equal(sourceHash, plan.sourceHash);
    await vscode.window.showTextDocument(document);
    let observation;
    if (plan.method === "textDocument/documentSymbol") observation = await outline(document);
    else if (plan.method === "textDocument/completion") observation = await completions(document, plan.start);
    else if (plan.method === "textDocument/inlayHint")
      observation = await inlayHints(document, plan.start, plan.end);
    else throw new Error("Unsupported editor request " + plan.method);
    records.push({ ...plan, sourceHash, observation });
  }
  if (run.plans.some(plan => plan.method === "textDocument/inlayHint")) await verifyHintAfterEdit(run.workspace);
  await writeFile(run.output, JSON.stringify({ layer: "editor", runId: run.id, inputHash: run.inputHash, records }),
    { flag: "wx" });
};
