import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Run under the selected compiler's global.json so its generator uses the matching SDK.
const [mode, source = process.env.XENON_COMPILER_ROOT] = process.argv.slice(2);
if (!source || !["--check", "--write"].includes(mode)) {
  throw new Error("Pass the Xenon checkout after npm's --, or set XENON_COMPILER_ROOT.");
}
const output = fileURLToPath(new URL("./editor-vocabulary.json", import.meta.url));
const result = spawnSync("dotnet", [
  "run", "--project", "engineering/Xenon.EditorVocabulary", "-c", "Release", "--", mode, output
], { cwd: resolve(source, "xenon"), stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
