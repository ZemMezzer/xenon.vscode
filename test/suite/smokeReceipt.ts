import { appendFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

export async function recordSmokeScenario(scenario: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const runId = env.XENON_TEST_RUN_ID;
  const report = env.XENON_TEST_INTEGRATION_REPORT;
  if (runId === undefined && report === undefined) {
    return;
  }
  if (!runId || !report || !isAbsolute(report)) {
    throw new Error("Integration reporting requires a run ID and an absolute report path.");
  }
  await appendFile(report, JSON.stringify({ runId, scenario }) + "\n", "utf8");
}
