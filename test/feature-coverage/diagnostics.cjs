const { setTimeout: delay } = require("node:timers/promises");

function diagnosticKeys(diagnostics) {
  return diagnostics.map(d => JSON.stringify([d.code, d.severity, d.message, d.source,
    d.range.start.line, d.range.start.character, d.range.end.line, d.range.end.character])).sort();
}

// VS Code's onDidChangeDiagnostics carries the URI but no source version.
// Wait until the public collection exposes the server's publication for this edit.
async function editorDiagnostics(version, latest, read, timeout = 20000) {
  const deadline = Date.now() + timeout;
  do {
    const publication = await latest();
    if (publication?.version === version) {
      const diagnostics = read();
      if (JSON.stringify(diagnosticKeys(publication.diagnostics)) === JSON.stringify(diagnosticKeys(diagnostics)))
        return diagnostics;
    }
    await delay(20);
  } while (Date.now() <= deadline);
  throw new Error("Editor diagnostics did not match the server publication for document version " + version);
}

module.exports = { editorDiagnostics };
