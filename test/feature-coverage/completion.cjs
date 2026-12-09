const assert = require("node:assert/strict");
const { join } = require("node:path");
const vscode = require("vscode");

// The language client's reverse converter only emits textEdit for items that
// originated as wire edits. VS Code also assigns ranges to plain completions.
function editorCompletion(item, convert) {
  const result = convert.asCompletionItem(item, true);
  if (item.filterText !== undefined) result.filterText = item.filterText;
  if (item.sortText !== undefined) result.sortText = item.sortText;
  const range = item.range ?? item.textEdit?.range;
  if (range && !result.textEdit) {
    const newText = result.insertText ?? result.label;
    result.textEdit = range.inserting
      ? { newText, insert: convert.asRange(range.inserting), replace: convert.asRange(range.replacing) }
      : { newText, range: convert.asRange(range) };
    delete result.insertText;
  }
  return result;
}

async function verifyCompletionApplication(directory) {
  const uri = vscode.Uri.file(join(directory, "apply-completion.xe"));
  const source = "int CompleteHere() { int counter = 7; return cou; }";
  await vscode.workspace.fs.writeFile(uri, Buffer.from(source));
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document);
  const offset = source.lastIndexOf("cou");
  const position = document.positionAt(offset + 3);
  const list = await vscode.commands.executeCommand("vscode.executeCompletionItemProvider", uri, position);
  const item = list?.items.find(item => (item.label.label ?? item.label) === "counter" &&
    item.kind === vscode.CompletionItemKind.Variable && item.detail === "int counter · local");
  assert.ok(item, "Missing local counter completion");
  const range = item.textEdit?.range ?? item.range?.replacing ?? item.range ??
    document.getWordRangeAtPosition(position) ?? new vscode.Range(position, position);
  const text = item.textEdit?.newText ?? item.insertText ?? item.label.label ?? item.label;
  assert.equal(typeof text, "string");
  const edit = new vscode.WorkspaceEdit();
  edit.set(uri, [vscode.TextEdit.replace(range, text), ...(item.additionalTextEdits ?? [])]);
  assert.ok(await vscode.workspace.applyEdit(edit));
  assert.equal(document.getText(), "int CompleteHere() { int counter = 7; return counter; }");
  const locations = await vscode.commands.executeCommand("vscode.executeDefinitionProvider", uri, document.positionAt(offset + 1));
  assert.equal(locations?.length, 1);
  const definition = locations[0];
  assert.equal((definition.targetUri ?? definition.uri).toString(), uri.toString());
  const target = definition.targetSelectionRange ?? definition.range;
  assert.equal(document.offsetAt(target.start), source.indexOf("counter"));
  assert.equal(document.getText(target), "counter");
}

module.exports = { editorCompletion, verifyCompletionApplication };
