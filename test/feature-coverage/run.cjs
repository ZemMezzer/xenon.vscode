const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");
const { runTests } = require("@vscode/test-electron");

async function run(journal) {
  const { workspace } = JSON.parse(readFileSync(journal, "utf8"));
  const extension = resolve(__dirname, "../..");
  const bundle = spawnSync(process.execPath, ["esbuild.mjs"], { cwd: extension, stdio: "inherit", windowsHide: true });
  if (bundle.status !== 0) throw new Error("Could not build the extension under test");
  await runTests({
    version: process.env.XENON_TEST_VSCODE_VERSION ?? "1.135.0",
    extensionDevelopmentPath: extension,
    extensionTestsPath: join(__dirname, "suite.cjs"),
    extensionTestsEnv: { XENON_COVERAGE_JOURNAL: journal },
    launchArgs: [workspace, "--disable-extensions", "--disable-workspace-trust",
      "--user-data-dir", join(dirname(journal), "editor-profile")],
  });
}

run(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
