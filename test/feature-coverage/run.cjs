const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { rm } = require("node:fs/promises");
const { dirname, join, resolve } = require("node:path");
const { runTests } = require("@vscode/test-electron");

// @vscode/test-electron launches Code through cmd.exe on Windows.
const launchPath = path => process.platform === "win32" ? `"${path}"` : path;

async function run(journal) {
  const run = JSON.parse(readFileSync(journal, "utf8"));
  const extension = resolve(__dirname, "../..");
  const bundle = spawnSync(process.execPath, ["esbuild.mjs"], { cwd: extension, stdio: "inherit", windowsHide: true });
  if (bundle.status !== 0) throw new Error("Could not build the extension under test");
  const records = [];
  for (const scenario of run.scenarios) {
    const output = join(dirname(journal), "editor-" + scenario.name + ".json");
    const profile = mkdtempSync(join(dirname(journal), "editor-profile-"));
    try {
      await runTests({
        version: process.env.XENON_TEST_VSCODE_VERSION ?? "1.135.0",
        extensionDevelopmentPath: extension, extensionTestsPath: join(__dirname, "suite.cjs"),
        extensionTestsEnv: { XENON_COVERAGE_JOURNAL: journal, XENON_COVERAGE_FIXTURE: scenario.name,
          XENON_COVERAGE_OUTPUT: output, XENON_TEST_SCENARIO: "feature-coverage" },
        launchArgs: [launchPath(scenario.directory), "--disable-extensions", "--disable-workspace-trust", "--user-data-dir", launchPath(profile)],
      });
    } finally {
      // VS Code helpers on Windows can briefly hold files after the host exits.
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    }
    const result = JSON.parse(readFileSync(output, "utf8"));
    if (result.runId !== run.id || result.inputHash !== run.inputHash || result.fixture !== scenario.name)
      throw new Error("Unexpected development-host execution identity");
    records.push(...result.records);
  }
  writeFileSync(run.output, JSON.stringify({ layer: "editor", runId: run.id, inputHash: run.inputHash, records }), { flag: "wx" });
}

run(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
