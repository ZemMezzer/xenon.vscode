const assert = require("node:assert/strict");
const { join } = require("node:path");
const vscode = require("vscode");

async function inlayHints(document, start, end) {
  const range = new vscode.Range(document.positionAt(start), document.positionAt(end));
  const deadline = Date.now() + 20000;
  do {
    const hints = await vscode.commands.executeCommand("vscode.executeInlayHintProvider", document.uri, range);
    if (Array.isArray(hints) && hints.length)
      return hints.map(hint => ({ position: hint.position.line + ":" + hint.position.character,
        label: hint.label, kind: hint.kind }));
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  return [];
}

async function verifyHintAfterEdit(workspace) {
  const uri = vscode.Uri.file(join(workspace, "hint-edit.xe"));
  const source = "int Main() { /*🌒*/ var value = 42; return 0; }";
  await vscode.workspace.fs.writeFile(uri, Buffer.from(source));
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document);
  const start = source.indexOf("value") + "value".length;
  const check = async type => assert.deepEqual(await inlayHints(document, start, start + 1),
    [{ position: "0:" + start, label: ": " + type, kind: vscode.InlayHintKind.Type }]);
  await check("int");
  const literal = source.indexOf("42");
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, new vscode.Range(document.positionAt(literal), document.positionAt(literal + 2)), "true");
  assert.ok(await vscode.workspace.applyEdit(edit));
  await check("bool");
  await document.save();
}

module.exports = { inlayHints, verifyHintAfterEdit };
