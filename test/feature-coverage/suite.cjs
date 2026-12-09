const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFile, writeFile } = require("node:fs/promises");
const { isAbsolute, join, relative } = require("node:path");
const vscode = require("vscode");
const { createConverter } = require("vscode-languageclient/lib/common/codeConverter");
const { verifyHintAfterEdit } = require("./inlay-hints.cjs");
const { editorCompletion, verifyCompletionApplication } = require("./completion.cjs");
const { editorDiagnostics } = require("./diagnostics.cjs");

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const coordinate = p => p.line + ":" + p.character;
const range = r => coordinate(r.start) + ".." + coordinate(r.end);
const command = (method, ...args) => vscode.commands.executeCommand(method, ...args);

async function currentGeneration(directory, files) {
  const entries = [];
  for (const path of [...files].sort()) {
    const uri = vscode.Uri.file(join(directory, path));
    const overlay = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    entries.push([path, hash(overlay ? overlay.getText() : await readFile(uri.fsPath))]);
  }
  return hash(JSON.stringify(entries));
}

function relativeUri(uri, directory) {
  if (uri.scheme !== "file") return uri.toString();
  const path = relative(directory, uri.fsPath);
  return isAbsolute(path) || path.startsWith("..") ? uri.toString() : path.replaceAll("\\", "/");
}

function normalized(value) {
  if (Array.isArray(value)) return value.map(normalized);
  if (!value || typeof value !== "object") return value;
  if (Number.isInteger(value.start?.line) && Number.isInteger(value.end?.line)) return range(value);
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, normalized(v)]));
}

function markup(content) {
  if (typeof content === "string") return { kind: "plaintext", value: content };
  if (content.language) return { kind: "markdown", value: "\x60\x60\x60" + content.language + "\n" + content.value + "\n\x60\x60\x60" };
  return { kind: "markdown", value: content.value };
}

function symbol(item, convert) {
  return { name: item.name, detail: item.detail, kind: convert.asSymbolKind(item.kind), tags: item.tags,
    range: item.range, selectionRange: item.selectionRange, children: item.children.map(child => symbol(child, convert)) };
}

async function tokens(document) {
  const legend = await command("vscode.provideDocumentSemanticTokensLegend", document.uri);
  const result = await command("vscode.provideDocumentSemanticTokens", document.uri);
  assert(legend && result, "Missing VS Code semantic token provider");
  assert.equal(result.data.length % 5, 0);
  let line = 0, column = 0;
  const rows = [];
  for (let i = 0; i < result.data.length; i += 5) {
    const [delta, start, length, type, flags] = result.data.subarray(i, i + 5);
    line += delta;
    column = (delta ? 0 : column) + start;
    const end = column + length;
    const text = document.lineAt(line).text;
    assert(length > 0 && end <= text.length && legend.tokenTypes[type]);
    const modifiers = legend.tokenModifiers.filter((_, bit) => (flags & (1 << bit)) !== 0);
    rows.push(line + ":" + column + "-" + end + " " + text.slice(column, end) + " | " + [legend.tokenTypes[type], ...modifiers].join(" "));
  }
  return rows;
}

async function observe(document, plan, directory) {
  const uri = document.uri, pos = document.positionAt(plan.start ?? 0);
  const convert = createConverter(target => relativeUri(target, directory));
  const commands = { "textDocument/definition": "vscode.executeDefinitionProvider",
    "textDocument/typeDefinition": "vscode.executeTypeDefinitionProvider", "textDocument/implementation": "vscode.executeImplementationProvider",
    "textDocument/references": "vscode.executeReferenceProvider" };
  if (commands[plan.method]) {
    const results = await command(commands[plan.method], uri, pos);
    return (results ?? []).map(loc => loc.targetUri ? { targetUri: relativeUri(loc.targetUri, directory),
      targetRange: loc.targetRange, targetSelectionRange: loc.targetSelectionRange, originSelectionRange: loc.originSelectionRange } : convert.asLocation(loc));
  }
  switch (plan.method) {
    case "textDocument/documentSymbol":
      return (await command("vscode.executeDocumentSymbolProvider", uri) ?? []).map(item => symbol(item, convert));
    case "workspace/symbol":
      return (await command("vscode.executeWorkspaceSymbolProvider", plan.search) ?? []).map(item => ({
        name: item.name, kind: convert.asSymbolKind(item.kind), tags: item.tags,
        containerName: item.containerName, location: convert.asLocation(item.location) }));
    case "textDocument/hover": {
      const hovers = (await command("vscode.executeHoverProvider", uri, pos) ?? []).map(item => ({
        contents: item.contents.length === 1 ? markup(item.contents[0]) : item.contents.map(markup), range: item.range }));
      return hovers.length < 2 ? hovers[0] ?? null : hovers;
    }
    case "textDocument/completion": {
      const list = await command("vscode.executeCompletionItemProvider", uri, pos);
      return list ? { isIncomplete: list.isIncomplete, items: list.items.map(item => ({
        ...editorCompletion(item, convert), documentation: item.documentation && markup(item.documentation),
      })) } : null;
    }
    case "textDocument/prepareRename": {
      const result = await command("vscode.prepareRename", uri, pos);
      return result ? { range: result.range ?? result, placeholder: result.placeholder } : null;
    }
    case "textDocument/rename": {
      const result = await command("vscode.executeDocumentRenameProvider", uri, pos, plan.newName);
      return result ? { changes: Object.fromEntries(result.entries().map(([target, edits]) =>
        [relativeUri(target, directory), edits.map(edit => convert.asTextEdit(edit))])) } : null;
    }
    case "textDocument/signatureHelp": {
      const result = await command("vscode.executeSignatureHelpProvider", uri, pos);
      return result ? { activeParameter: result.activeParameter, activeSignature: result.activeSignature,
        signatures: result.signatures.map(item => ({ label: item.label, documentation: item.documentation && markup(item.documentation),
          activeParameter: item.activeParameter, parameters: item.parameters.map(p => ({ label: p.label,
            documentation: p.documentation && markup(p.documentation) })) })) } : null;
    }
    case "textDocument/semanticTokens/full": return tokens(document);
    case "textDocument/inlayHint": {
      const span = new vscode.Range(pos, document.positionAt(plan.end));
      const hints = await command("vscode.executeInlayHintProvider", uri, span);
      return (hints ?? []).map(h => ({ ...convert.asInlayHint(h), position: coordinate(h.position) }));
    }
    case "textDocument/publishDiagnostics":
      return editorDiagnostics(document.version, () => command("xenon.test.getDiagnosticPublication", uri),
        () => convert.asDiagnosticsSync(vscode.languages.getDiagnostics(uri)));
    default: throw new Error("Unsupported editor request " + plan.method);
  }
}

exports.run = async () => {
  const run = JSON.parse(await readFile(process.env.XENON_COVERAGE_JOURNAL, "utf8"));
  const scenario = run.scenarios.find(item => item.name === process.env.XENON_COVERAGE_FIXTURE);
  const directory = scenario.directory;
  for (const [file, expected] of Object.entries(scenario.hashes)) assert.equal(hash(await readFile(join(directory, file))), expected);
  const extension = vscode.extensions.getExtension("zem.xenon");
  assert(extension, "The Xenon extension must be installed in the development host");
  await extension.activate();
  const records = [];
  for (const step of scenario.steps) {
    const uri = vscode.Uri.file(join(directory, step.file));
    const document = await vscode.workspace.openTextDocument(uri);
    assert.equal(document.languageId, "xenon");
    await vscode.window.showTextDocument(document, { preview: false });
    const changed = document.getText() !== step.source;
    if (changed) {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), step.source);
      assert(await vscode.workspace.applyEdit(edit));
    }
    assert.equal(document.getText(), step.source);
    const generation = await currentGeneration(directory, scenario.sourceFiles);
    assert.equal(generation, step.generation, "Fixture workspace differs before editor requests");
    const owners = await command("xenon.test.getDocumentOwners", uri);
    assert.equal(owners?.length, 1, "Expected exactly one Xenon language client for " + uri);
    for (const plan of step.plans) {
      try {
        const sourceHash = hash(document.getText());
        assert.equal(sourceHash, plan.sourceHash);
        let observation;
        try { observation = await observe(document, plan, directory); }
        catch (error) {
          if (plan.expectedErrorCode == null) throw error;
          observation = { editorError: error.message };
        }
        records.push({ ...plan, sourceHash, generation,
          observation: plan.method === "textDocument/completion" ? observation : normalized(observation) });
      } catch (error) {
        throw new Error(plan.fixture + "#" + plan.query + " (" + plan.method + "): " + error.stack);
      }
    }
    assert.equal(await currentGeneration(directory, scenario.sourceFiles), generation, "Workspace changed during editor requests");
  }
  if (scenario.name === "bindings-and-scope" && records.some(r => r.method === "textDocument/inlayHint"))
    await verifyHintAfterEdit(directory);
  if (scenario.name === "struct-construction-services" && records.some(r => r.method === "textDocument/completion"))
    await verifyCompletionApplication(directory);
  await writeFile(process.env.XENON_COVERAGE_OUTPUT, JSON.stringify({
    runId: run.id, inputHash: run.inputHash, fixture: scenario.name, records }), { flag: "wx" });
};
