import assert from "node:assert/strict";
import * as vscode from "vscode";
import { recordSmokeScenario } from "./smokeReceipt";

const EXTENSION_ID = "zem.xenon";
const scenario = process.env.XENON_TEST_SCENARIO;
interface TestPaths {
  readonly root: string;
  readonly source: string;
  readonly coreSource: string;
  readonly appSource: string;
  readonly projectA: string;
  readonly projectB: string;
  readonly aWorkspace: string;
  readonly bWorkspace: string;
  readonly aProject: string;
  readonly bProject: string;
  readonly aLibrary: string;
  readonly aMain: string;
  readonly bLibrary: string;
  readonly bMain: string;
  readonly projectSource: string;
  readonly looseSource: string;
  readonly parentRoot: string;
  readonly nestedRoot: string;
  readonly parentSource: string;
  readonly nestedSource: string;
  readonly project: string;
  readonly toolSource: string;
  readonly toolProject: string;
  readonly workspace: string;
}
interface TopologySnapshot {
  readonly generation: number;
  readonly clients: readonly {
    readonly key: string;
    readonly instanceId: string;
    readonly watcherCount: number;
  }[];
}
const paths = JSON.parse(process.env.XENON_TEST_PATHS ?? "{}") as TestPaths;

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, `${EXTENSION_ID} must be installed in the Extension Development Host`);
  await extension.activate();
  assert.equal(extension.isActive, true, "extension must activate");

  switch (scenario) {
    case "using":
      await testUsingDeclarations(extension.extensionUri);
      break;
    case "allocators":
      await testAllocators();
      break;
    case "xws":
      await testWorkspaceDiscovery();
      break;
    case "xeproj":
      await testProjectDiscovery();
      break;
    case "dynamic-configuration":
      await testDynamicConfigurationDiscovery();
      break;
    case "loose":
      await testLooseFile();
      break;
    case "outside-workspace":
      await testOutsideWorkspaceLooseFile();
      break;
    case "multi-root":
      await testMultiRoot();
      break;
    case "nested-topology":
      await testNestedTopology();
      break;
    default:
      throw new Error(`Unknown integration scenario '${scenario}'.`);
  }
  await recordSmokeScenario(scenario);
}

async function testUsingDeclarations(extensionUri: vscode.Uri): Promise<void> {
  const document = await openXenon(paths.source);
  const hovers = await waitForHover(document, positionOf(document, "owned", true));
  const hoverText = hovers.flatMap(hover => hover.contents.map(content =>
    typeof content === "string" ? content : content.value)).join("\n");
  assert.match(hoverText, /Resource\*/);
  assert.match(hoverText, /readonly/);
  const definitions = await waitForDefinitions(document, positionOf(document, "owned", true));
  assertDefinitionTargets(definitions, paths.source, paths.root);
  const declarationLine = document.positionAt(document.getText().indexOf("using var owned")).line;
  assert.ok(definitions.some(definition =>
    ("targetUri" in definition ? definition.targetSelectionRange ?? definition.targetRange : definition.range).start.line === declarationLine));
  const references = await vscode.commands.executeCommand<vscode.Location[]>(
    "vscode.executeReferenceProvider", document.uri, positionOf(document, "owned"));
  assert.equal(references?.length, 3);
  const completion = await vscode.commands.executeCommand<vscode.CompletionList>(
    "vscode.executeCompletionItemProvider", document.uri,
    document.positionAt(document.getText().indexOf("using var owned")));
  assert.ok(completion?.items.some(item =>
    (typeof item.label === "string" ? item.label : item.label.label) === "using"));

  // Expand the shipped snippets in the real editor and let the compiler check them.
  const snippetBytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(extensionUri, "resources", "xenon.code-snippets"));
  const snippets = JSON.parse(Buffer.from(snippetBytes).toString("utf8")) as Record<string, { prefix: string; body: string }>;
  const editor = await vscode.window.showTextDocument(document);
  for (const [index, prefix] of ["using", "usingptr", "usingarray", "usingalloc"].entries()) {
    const snippet = Object.values(snippets).find(value => value.prefix === prefix);
    assert.ok(snippet, `missing shipped snippet '${prefix}'`);
    await editor.insertSnippet(new vscode.SnippetString(
      `\nvoid Snippet${index}(Heap* provider, int length) {\n${snippet.body}\n}\n`),
      document.positionAt(document.getText().length));
  }
  await waitForHover(document, positionOf(document, "Snippet3"));
  assert.deepEqual(vscode.languages.getDiagnostics(document.uri).filter(d => d.severity === vscode.DiagnosticSeverity.Error), []);

  const rename = await vscode.commands.executeCommand<vscode.WorkspaceEdit>(
    "vscode.executeDocumentRenameProvider", document.uri, positionOf(document, "owned", true), "renamed");
  assert.ok(rename);
  assert.equal(rename.get(document.uri).filter(edit => document.getText(edit.range) === "owned").length, 3);
  assert.equal(await vscode.workspace.applyEdit(rename), true);
  await waitForHover(document, positionOf(document, "renamed", true));

  const invalid = new vscode.WorkspaceEdit();
  invalid.insert(document.uri, document.positionAt(document.getText().indexOf("return renamed")),
    "renamed = new Resource();\n    ");
  invalid.insert(document.uri, document.positionAt(document.getText().length),
    "\nvoid MissingInitializer() { using Resource* missing; }\n");
  assert.equal(await vscode.workspace.applyEdit(invalid), true);
  const errors = await retry(async () => {
    const diagnostics = vscode.languages.getDiagnostics(document.uri);
    const readonly = diagnostics.some(d => d.message.includes("a 'using' local cannot be reassigned"));
    const initializer = diagnostics.some(d =>
      String(typeof d.code === "object" ? d.code.value : d.code) === "XE2289");
    return readonly && initializer
      ? diagnostics.filter(d => d.severity === vscode.DiagnosticSeverity.Error)
      : undefined;
  }, "using readonly and initializer diagnostics");
  const invalidLines = [positionOf(document, "renamed =", true).line, positionOf(document, "using Resource* missing").line];
  assert.ok(errors.every(d => invalidLines.includes(d.range.start.line)),
    "the fixture and expanded snippets must have no errors outside the deliberately invalid declarations");
}

async function testAllocators(): Promise<void> {
  const document = await openXenon(paths.source);
  const hover = await waitForHover(document, positionOf(document, "Heap"));
  assert.ok(hover.some(item => item.contents.some(content =>
    (typeof content === "string" ? content : content.value).includes("allocator Heap"))));
  const operationHover = await waitForHover(document, positionOf(document, "@Value"));
  assert.equal(document.languageId, "xenon");
  const [legend, tokens] = await Promise.all([
    vscode.commands.executeCommand<vscode.SemanticTokensLegend>("vscode.provideDocumentSemanticTokensLegend", document.uri),
    vscode.commands.executeCommand<vscode.SemanticTokens>("vscode.provideDocumentSemanticTokens", document.uri)
  ]);
  assert.ok(legend && tokens, "the Xenon client must register its semantic token provider");
  const malloc = document.positionAt(document.getText().indexOf("malloc("));
  let tokenLine = 0, tokenColumn = 0;
  let matched = false;
  assert.equal(tokens.data.length % 5, 0);
  for (let i = 0; i < tokens.data.length; i += 5) {
    const delta = tokens.data[i]!;
    tokenLine += delta;
    tokenColumn = (delta === 0 ? tokenColumn : 0) + tokens.data[i + 1]!;
    if (tokenLine !== malloc.line || tokenColumn !== malloc.character) continue;
    assert.equal(tokens.data[i + 2], "malloc".length);
    assert.equal(legend.tokenTypes[tokens.data[i + 3]!], "lifetimeOperation");
    const library = legend.tokenModifiers.indexOf("defaultLibrary");
    assert.ok(library >= 0 && (tokens.data[i + 4]! & (1 << library)) !== 0);
    matched = true;
  }
  assert.ok(matched, "malloc must have a semantic token at its source position");
  assert.ok(operationHover.some(item => item.contents.some(content =>
    (typeof content === "string" ? content : content.value).includes("@Value(Heap* provider)"))));
  const providerPosition = document.positionAt(document.getText().indexOf("new(provider)") + 5);
  const contextHover = await waitForHover(document, positionOf(document, "@Arena"));
  assert.ok(contextHover.some(item => item.contents.some(content =>
    (typeof content === "string" ? content : content.value).includes("@Arena(Heap* provider)"))));
  const definitions = await waitForDefinitions(document, providerPosition);
  assertDefinitionTargets(definitions, paths.source, paths.root);
  const references = await vscode.commands.executeCommand<vscode.Location[]>(
    "vscode.executeReferenceProvider", document.uri, providerPosition);
  assert.ok(references && references.length >= 3);
  const completion = await vscode.commands.executeCommand<vscode.CompletionList>(
    "vscode.executeCompletionItemProvider", document.uri, positionOf(document, "allocator"));
  assert.ok(completion?.items.some(item => (typeof item.label === "string" ? item.label : item.label.label) === "allocator"));
  const signature = await vscode.commands.executeCommand<vscode.SignatureHelp>(
    "vscode.executeSignatureHelpProvider", document.uri,
    document.positionAt(document.getText().indexOf("Value(2, 3)") + "Value(2, ".length));
  assert.equal(signature?.activeParameter, 1);
  const symbols = await waitForWorkspaceSymbols("+Heap");
  assert.ok(symbols.some(symbol => symbol.name === "+Heap"));
  const rename = await vscode.commands.executeCommand<vscode.WorkspaceEdit>(
    "vscode.executeDocumentRenameProvider", document.uri, positionOf(document, "-Heap"), "Provider");
  assert.ok(rename);
  assert.ok(rename.get(document.uri).some(edit => document.getText(edit.range) === "Heap" &&
    edit.range.start.line === document.positionAt(document.getText().indexOf("+Heap")).line));
  assert.equal(await vscode.workspace.applyEdit(rename), true);
  assert.equal(document.getText().includes("Heap"), false);
  await waitForHover(document, positionOf(document, "Provider"));
  // A deliberate allocator error confirms that diagnostic publishing is live.
  const invalid = new vscode.WorkspaceEdit();
  invalid.insert(document.uri, new vscode.Position(document.lineCount, 0),
    "\nvoid Invalid() { Value* broken = new Value(1, 2); }\n" +
    "struct Bad { allocator Provider* context; int ordinary; @Bad() { ordinary = 1; } void Reset() { context = null; } }\n");
  await vscode.workspace.applyEdit(invalid);
  await retry(async () => vscode.languages.getDiagnostics(document.uri).some(diagnostic =>
    String(typeof diagnostic.code === "object" ? diagnostic.code.value : diagnostic.code) === "XE0803")
      ? true : undefined, "allocation-constructor diagnostic");
  await retry(async () => {
    const codes = vscode.languages.getDiagnostics(document.uri).map(d =>
      String(typeof d.code === "object" ? d.code.value : d.code));
    return codes.includes("XE0805") && codes.includes("XE0806") ? true : undefined;
  }, "strict allocator field diagnostics");

  const moreDiagnostics = new vscode.WorkspaceEdit();
  moreDiagnostics.insert(document.uri, new vscode.Position(document.lineCount, 0),
    "\nstruct InvalidField { allocator int bad; }\n" +
    "struct Restricted { private @Restricted(Provider* heap) {} public @Restricted() {} }\n" +
    "void Outside(Provider* heap) { Restricted* value = new(heap) Restricted(); }\n");
  await vscode.workspace.applyEdit(moreDiagnostics);
  await retry(async () => vscode.languages.getDiagnostics(document.uri).some(diagnostic =>
    String(typeof diagnostic.code === "object" ? diagnostic.code.value : diagnostic.code) === "XE0808" &&
    document.getText(diagnostic.range) === "int") ? true : undefined, "allocator field type diagnostic");
  await retry(async () => vscode.languages.getDiagnostics(document.uri).some(diagnostic =>
    String(typeof diagnostic.code === "object" ? diagnostic.code.value : diagnostic.code) === "XE2004" &&
    diagnostic.message.includes("@Restricted(Provider*)") &&
    document.getText(diagnostic.range) === "new") ? true : undefined, "inaccessible context constructor diagnostic");
}

async function testWorkspaceDiscovery(): Promise<void> {
  assert.equal(vscode.workspace.getConfiguration("xenon").get<string>("executablePath"), "");
  const app = await openXenon(paths.appSource);
  const definitions = await waitForDefinitions(app, positionOf(app, "SharedValue"));
  assertDefinitionTargets(definitions, paths.coreSource, paths.root);
}

async function testProjectDiscovery(): Promise<void> {
  const document = await openXenon(paths.source);
  const definitions = await waitForDefinitions(document, positionOf(document, "Helper", true));
  assertDefinitionTargets(definitions, paths.source, paths.root);
}

async function testDynamicConfigurationDiscovery(): Promise<void> {
  await waitForClientTargets(1, false);

  await writeTextFile(paths.project, projectFile("Created", "executable"));
  await writeTextFile(paths.source,
    "namespace Created; public int CreatedAfterStart() { return 42; }\n");
  const projectSymbols = await waitForWorkspaceSymbols("CreatedAfterStart");
  assert.ok(projectSymbols.some((symbol) => symbol.name === "CreatedAfterStart"),
    "a .xeproj created after LSP initialization must be indexed without a restart");

  await writeTextFile(paths.toolProject, projectFile("Tools", "static-library"));
  await writeTextFile(paths.toolSource,
    "namespace Tools; public int AddedByWorkspace() { return 7; }\n");
  await writeTextFile(paths.workspace,
    "[workspace]\nname = \"Created Workspace\"\nprojects = [\"Created.xeproj\", \"Tools/Tools.xeproj\"]\n");
  const workspaceSymbols = await waitForWorkspaceSymbols("AddedByWorkspace");
  assert.ok(workspaceSymbols.some((symbol) => symbol.name === "AddedByWorkspace"),
    "an .xws created after LSP initialization must be indexed without a restart");
}

async function testLooseFile(): Promise<void> {
  assert.equal(vscode.workspace.workspaceFolders, undefined, "standalone file must not require a workspace folder");
  const document = await openXenon(paths.source);
  const hovers = await waitForHover(document, positionOf(document, "looseValue", true));
  assert.ok(hovers.length > 0, "standalone loose file must receive semantic tooling");
}

async function testOutsideWorkspaceLooseFile(): Promise<void> {
  assert.equal(vscode.workspace.workspaceFolders?.length, 1, "project workspace must remain open");
  const project = await openXenon(paths.projectSource);
  const projectDefinitions = await waitForDefinitions(project, positionOf(project, "ProjectOnly", true));
  assertDefinitionTargets(projectDefinitions, paths.projectSource, paths.root);
  await waitForClientTargets(1, false);
  await assertSingleOwner(project, folderKey(paths.root));

  const loose = await openXenon(paths.looseSource);
  assert.equal(vscode.workspace.getWorkspaceFolder(loose.uri), undefined, "loose file must be outside the workspace");
  const hovers = await waitForHover(loose, positionOf(loose, "looseValue", true));
  assert.ok(hovers.length > 0, "outside-workspace loose file must receive semantic tooling");
  await waitForClientTargets(2, true);
  await assertSingleOwner(loose, "standalone");

  const leakedDefinitions = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
    "vscode.executeDefinitionProvider",
    loose.uri,
    positionOf(loose, "ProjectOnly")
  );
  assert.equal(leakedDefinitions?.length ?? 0, 0, "folder symbols must not resolve in the loose-file client");
  await assertWorkspaceSymbolCount("ProjectOnly", paths.root, 1);

  await vscode.window.showTextDocument(loose);
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  await waitForEditorClosed(loose.uri);
  await waitForClientTargets(2, true);
  await assertRootDefinitions(project, "ProjectOnly", paths.projectSource, paths.root, paths.looseSource);
  await assertWorkspaceSymbolCount("ProjectOnly", paths.root, 1);
}

async function testMultiRoot(): Promise<void> {
  assert.equal(vscode.workspace.workspaceFolders?.length, 2, "multi-root workspace must expose both roots");
  const documentA = await openXenon(paths.aMain);
  const documentB = await openXenon(paths.bMain);

  await assertRootDefinitions(documentA, "OnlyA", paths.aLibrary, paths.projectA, paths.projectB);
  await assertRootDefinitions(documentB, "OnlyB", paths.bLibrary, paths.projectB, paths.projectA);
  await assertWorkspaceSymbolIsolation("OnlyA", paths.projectA, paths.projectB);
  await assertWorkspaceSymbolIsolation("OnlyB", paths.projectB, paths.projectA);
  await waitForClientTargets(2, false);
  await assertSingleOwner(documentA, folderKey(paths.projectA));
  await assertSingleOwner(documentB, folderKey(paths.projectB));

  const loose = await openXenon(paths.looseSource);
  assert.equal(vscode.workspace.getWorkspaceFolder(loose.uri), undefined);
  const looseHovers = await waitForHover(loose, positionOf(loose, "outsideValue", true));
  assert.ok(looseHovers.length > 0, "multi-root external loose file must receive semantic tooling");
  await waitForClientTargets(3, true);
  await assertSingleOwner(loose, "standalone");
  await assertWorkspaceSymbolCount("OnlyA", paths.projectA, 1);
  await assertWorkspaceSymbolCount("OnlyB", paths.projectB, 1);
  await appendNewline(paths.aLibrary);
  await delay(750);
  await assertRootDefinitions(documentA, "OnlyA", paths.aLibrary, paths.projectA, paths.projectB);
  await assertRootDefinitions(documentB, "OnlyB", paths.bLibrary, paths.projectB, paths.projectA);
  await appendNewline(paths.aProject);
  await delay(750);
  await assertRootDefinitions(documentA, "OnlyA", paths.aLibrary, paths.projectA, paths.projectB);
  await assertRootDefinitions(documentB, "OnlyB", paths.bLibrary, paths.projectB, paths.projectA);
  await appendNewline(paths.aWorkspace);
  await delay(750);
  await assertRootDefinitions(documentB, "OnlyB", paths.bLibrary, paths.projectB, paths.projectA);
  await appendNewline(paths.bWorkspace);
  await delay(750);
  await assertRootDefinitions(documentA, "OnlyA", paths.aLibrary, paths.projectA, paths.projectB);

  const beforeRestart = await getTopologySnapshot();
  await vscode.commands.executeCommand("xenon.restartLanguageServer");
  const afterRestart = await waitForRebuiltTopology(beforeRestart, 3, true);
  await assertRootDefinitions(documentA, "OnlyA", paths.aLibrary, paths.projectA, paths.projectB);
  await assertRootDefinitions(documentB, "OnlyB", paths.bLibrary, paths.projectB, paths.projectA);
  assertWatcherTopology(afterRestart);

  const executable = process.env.XENON_TEST_EXECUTABLE;
  assert.ok(executable);
  // Whitespace is normalized by selectExecutable, but always changes the setting
  // even when the supplied path already uses forward slashes (or runs on Unix).
  const alternateConfiguration = ` ${executable} `;
  const beforeConfigurationRestart = await getTopologySnapshot();
  await vscode.workspace.getConfiguration("xenon").update(
    "executablePath",
    alternateConfiguration,
    vscode.ConfigurationTarget.Workspace
  );
  const afterConfigurationRestart = await waitForRebuiltTopology(beforeConfigurationRestart, 3, true);
  await assertRootDefinitions(documentA, "OnlyA", paths.aLibrary, paths.projectA, paths.projectB);
  await assertRootDefinitions(documentB, "OnlyB", paths.bLibrary, paths.projectB, paths.projectA);
  assertWatcherTopology(afterConfigurationRestart);

  let previousTopology = afterConfigurationRestart;
  for (let cycle = 1; cycle <= 2; cycle++) {
    const removed = vscode.workspace.updateWorkspaceFolders(1, 1);
    assert.equal(removed, true, `ProjectB must be removable in topology cycle ${cycle}`);
    await waitForFolderCount(1);
    const removedTopology = await waitForRebuiltTopology(previousTopology, 2, true);
    assertWatcherTopology(removedTopology);
    await assertSingleOwner(documentA, folderKey(paths.projectA));
    await assertSingleOwner(documentB, "standalone");
    await assertSingleOwner(loose, "standalone");
    const bHovers = await waitForHover(documentB, positionOf(documentB, "bLocal", true));
    assert.ok(bHovers.length > 0, "ProjectB document must retain loose semantic tooling after removal");
    await assertNoWorkspaceSymbol("OnlyB", paths.projectB);

    const added = vscode.workspace.updateWorkspaceFolders(1, 0, {
      name: "ProjectB",
      uri: vscode.Uri.file(paths.projectB)
    });
    assert.equal(added, true, `ProjectB must be re-addable in topology cycle ${cycle}`);
    await waitForFolderCount(2);
    const addedTopology = await waitForRebuiltTopology(removedTopology, 3, true);
    assertWatcherTopology(addedTopology);
    await assertSingleOwner(documentA, folderKey(paths.projectA));
    await assertSingleOwner(documentB, folderKey(paths.projectB));
    await assertSingleOwner(loose, "standalone");
    await assertRootDefinitions(documentB, "OnlyB", paths.bLibrary, paths.projectB, paths.projectA);
    await assertWorkspaceSymbolCount("OnlyB", paths.projectB, 1);
    const looseAfterTopology = await waitForHover(loose, positionOf(loose, "outsideValue", true));
    assert.ok(looseAfterTopology.length > 0, "external loose file must survive folder topology rebuilds");
    previousTopology = addedTopology;
  }

  await vscode.window.showTextDocument(loose);
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  await waitForEditorClosed(loose.uri);
  await waitForClientTargets(3, true);

  await vscode.commands.executeCommand("xenon.showLanguageServerOutput");
}

async function testNestedTopology(): Promise<void> {
  assert.equal(vscode.workspace.workspaceFolders?.length, 2, "nested scenario must start with two roots");
  const parent = await openXenon(paths.parentSource);
  const nested = await openXenon(paths.nestedSource);
  await waitForClientTargets(2, false);
  assert.equal(vscode.workspace.getWorkspaceFolder(nested.uri)?.uri.fsPath.toLowerCase(), paths.nestedRoot.toLowerCase());
  await assertSingleOwner(parent, folderKey(paths.parentRoot));
  await assertSingleOwner(nested, folderKey(paths.nestedRoot));
  await assertWorkspaceSymbolCount("NestedOnly", paths.nestedRoot, 1);

  const initial = await getTopologySnapshot();
  const removed = vscode.workspace.updateWorkspaceFolders(1, 1);
  assert.equal(removed, true, "nested workspace folder must be removable");
  await waitForFolderCount(1);
  const parentOwned = await waitForRebuiltTopology(initial, 1, false);
  assertWatcherTopology(parentOwned);
  assert.equal(vscode.workspace.getWorkspaceFolder(nested.uri)?.uri.fsPath.toLowerCase(), paths.parentRoot.toLowerCase());
  await assertSingleOwner(parent, folderKey(paths.parentRoot));
  await assertSingleOwner(nested, folderKey(paths.parentRoot));
  const nestedHovers = await waitForHover(nested, positionOf(nested, "nestedLocal", true));
  assert.ok(nestedHovers.length > 0, "nested document must transfer to the parent client");

  const added = vscode.workspace.updateWorkspaceFolders(1, 0, {
    name: "Nested",
    uri: vscode.Uri.file(paths.nestedRoot)
  });
  assert.equal(added, true, "nested workspace folder must be re-addable");
  await waitForFolderCount(2);
  const nestedOwned = await waitForRebuiltTopology(parentOwned, 2, false);
  assertWatcherTopology(nestedOwned);
  assert.equal(vscode.workspace.getWorkspaceFolder(nested.uri)?.uri.fsPath.toLowerCase(), paths.nestedRoot.toLowerCase());
  await assertSingleOwner(parent, folderKey(paths.parentRoot));
  await assertSingleOwner(nested, folderKey(paths.nestedRoot));
  await assertRootDefinitions(nested, "NestedOnly", paths.nestedSource, paths.nestedRoot, paths.parentSource);
  await assertWorkspaceSymbolCount("NestedOnly", paths.nestedRoot, 1);
}

async function assertRootDefinitions(
  document: vscode.TextDocument,
  symbol: string,
  expectedFile: string,
  expectedRoot: string,
  forbiddenRoot: string
): Promise<void> {
  const definitions = await waitForDefinitions(document, positionOf(document, symbol));
  assertDefinitionTargets(definitions, expectedFile, expectedRoot);
  for (const definition of definitions) {
    assert.equal(
      uriOf(definition).fsPath.toLowerCase().startsWith(forbiddenRoot.toLowerCase()),
      false,
      `${symbol} must not resolve into another root`
    );
  }
}

async function assertWorkspaceSymbolIsolation(
  query: string,
  expectedRoot: string,
  forbiddenRoot: string
): Promise<void> {
  const symbols = await waitForWorkspaceSymbols(query);
  assert.ok(
    symbols.some((symbol) => symbol.location.uri.fsPath.toLowerCase().startsWith(expectedRoot.toLowerCase())),
    `${query} must exist in its root`
  );
  assert.equal(
    symbols.some((symbol) => symbol.location.uri.fsPath.toLowerCase().startsWith(forbiddenRoot.toLowerCase())),
    false,
    `${query} must not leak into the other root`
  );
}

async function assertWorkspaceSymbolCount(query: string, expectedRoot: string, expectedCount: number): Promise<void> {
  const symbols = await waitForWorkspaceSymbols(query);
  const matching = symbols.filter((symbol) =>
    symbol.name === query && symbol.location.uri.fsPath.toLowerCase().startsWith(expectedRoot.toLowerCase()));
  assert.equal(matching.length, expectedCount, `${query} must be reported once by its owning routing domain`);
}

async function assertNoWorkspaceSymbol(query: string, forbiddenRoot: string): Promise<void> {
  const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
    "vscode.executeWorkspaceSymbolProvider",
    query
  ) ?? [];
  assert.equal(
    symbols.some((symbol) =>
      symbol.name === query && symbol.location.uri.fsPath.toLowerCase().startsWith(forbiddenRoot.toLowerCase())),
    false,
    `${query} from retired routing domain must not remain in workspace symbols`
  );
}

async function assertSingleOwner(document: vscode.TextDocument, expectedKey: string): Promise<void> {
  await retry(async () => {
    const owners = await vscode.commands.executeCommand<readonly string[]>(
      "xenon.test.getDocumentOwners",
      document.uri
    );
    return Array.isArray(owners) && owners.length === 1 && owners[0] === expectedKey ? true : undefined;
  }, `single owner '${expectedKey}' for '${document.uri.fsPath}'`);
}

function folderKey(path: string): string {
  return vscode.Uri.file(path).toString();
}

async function getTopologySnapshot(): Promise<TopologySnapshot> {
  const snapshot = await vscode.commands.executeCommand<TopologySnapshot>("xenon.test.getTopologySnapshot");
  assert.ok(snapshot, "test topology snapshot must be available");
  return snapshot;
}

async function waitForRebuiltTopology(
  previous: TopologySnapshot,
  clientCount: number,
  standalone: boolean
): Promise<TopologySnapshot> {
  const previousIds = new Set(previous.clients.map((client) => client.instanceId));
  return retry(async () => {
    const snapshot = await vscode.commands.executeCommand<TopologySnapshot>("xenon.test.getTopologySnapshot");
    if (snapshot === undefined || snapshot.generation <= previous.generation ||
        snapshot.clients.length !== clientCount ||
        snapshot.clients.some((client) => previousIds.has(client.instanceId)) ||
        snapshot.clients.some((client) => client.key === "standalone") !== standalone) {
      return undefined;
    }
    return snapshot;
  }, `rebuilt topology generation after ${previous.generation}`);
}

function assertWatcherTopology(snapshot: TopologySnapshot): void {
  for (const client of snapshot.clients) {
    assert.equal(
      client.watcherCount,
      client.key === "standalone" ? 0 : 4,
      `${client.key} must have the expected watcher count`
    );
  }
}

async function openXenon(path: string): Promise<vscode.TextDocument> {
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path));
  assert.equal(document.languageId, "xenon", ".xe files must use the Xenon language ID");
  await vscode.window.showTextDocument(document);
  return document;
}

function positionOf(document: vscode.TextDocument, text: string, last = false): vscode.Position {
  const source = document.getText();
  const index = last ? source.lastIndexOf(text) : source.indexOf(text);
  assert.notEqual(index, -1, `Test source must contain '${text}'`);
  return document.positionAt(index + 1);
}

async function waitForDefinitions(
  document: vscode.TextDocument,
  position: vscode.Position
): Promise<readonly (vscode.Location | vscode.LocationLink)[]> {
  return retry(async () => {
    const definitions = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
      "vscode.executeDefinitionProvider",
      document.uri,
      position
    );
    return Array.isArray(definitions) && definitions.length > 0 ? definitions : undefined;
  }, "definition");
}

async function waitForHover(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Hover[]> {
  return retry(async () => {
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      document.uri,
      position
    );
    return Array.isArray(hovers) && hovers.length > 0 ? hovers : undefined;
  }, "hover");
}

async function waitForWorkspaceSymbols(query: string): Promise<vscode.SymbolInformation[]> {
  return retry(async () => {
    const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
      "vscode.executeWorkspaceSymbolProvider",
      query
    );
    return Array.isArray(symbols) && symbols.length > 0 ? symbols : undefined;
  }, `workspace symbol '${query}'`);
}

function assertDefinitionTargets(
  definitions: readonly (vscode.Location | vscode.LocationLink)[],
  expectedFile: string,
  expectedRoot: string
): void {
  const actualPaths = definitions.map((definition) => uriOf(definition).fsPath);
  assert.ok(
    actualPaths.some((path) => path.toLowerCase() === expectedFile.toLowerCase()),
    `Expected definition '${expectedFile}', received: ${actualPaths.join(", ")}`
  );
  assert.ok(
    actualPaths.every((path) => path.toLowerCase().startsWith(expectedRoot.toLowerCase())),
    `Definitions escaped '${expectedRoot}': ${actualPaths.join(", ")}`
  );
}

function uriOf(definition: vscode.Location | vscode.LocationLink): vscode.Uri {
  return "uri" in definition ? definition.uri : definition.targetUri;
}

async function appendNewline(path: string): Promise<void> {
  const uri = vscode.Uri.file(path);
  const content = await vscode.workspace.fs.readFile(uri);
  const next = new Uint8Array(content.length + 1);
  next.set(content);
  next[content.length] = 10;
  await vscode.workspace.fs.writeFile(uri, next);
}

async function writeTextFile(path: string, content: string): Promise<void> {
  const uri = vscode.Uri.file(path);
  await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, ".."));
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
}

function projectFile(name: string, type: "executable" | "static-library"): string {
  return `[project]\nname = "${name}"\ntype = "${type}"\n\n[source]\nroot = "src"\n`;
}

async function waitForFolderCount(count: number): Promise<void> {
  await retry(async () => vscode.workspace.workspaceFolders?.length === count ? true : undefined, `folder count ${count}`);
}

async function waitForClientTargets(count: number, standalone: boolean): Promise<readonly string[]> {
  return retry(async () => {
    const targets = await vscode.commands.executeCommand<readonly string[]>("xenon.test.getClientTargets");
    return Array.isArray(targets) && targets.length === count && targets.includes("standalone") === standalone
      ? targets
      : undefined;
  }, `${count} client target(s), standalone=${standalone}`);
}

async function waitForEditorClosed(uri: vscode.Uri): Promise<void> {
  await retry(async () => vscode.window.visibleTextEditors.some((editor) => editor.document.uri.toString() === uri.toString())
    ? undefined
    : true, `editor '${uri.fsPath}' to close`);
}

async function retry<T>(operation: () => Promise<T | undefined>, description: string): Promise<T> {
  const deadline = Date.now() + 20_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const result = await operation();
      if (result !== undefined) {
        return result;
      }
    } catch (error: unknown) {
      lastError = error;
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${description}. Last error: ${String(lastError)}`);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
