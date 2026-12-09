import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { recordSmokeScenario } from "../suite/smokeReceipt";

test("integration receipts preserve each completed host scenario and its run ID", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "xenon-smoke-receipt-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const report = join(dir, "completed.jsonl");
  const env = { XENON_TEST_RUN_ID: "run-a", XENON_TEST_INTEGRATION_REPORT: report };
  for (const scenario of ["xeproj", "loose", "xeproj"]) {
    await recordSmokeScenario(scenario, env);
  }
  const receipts = (await readFile(report, "utf8")).trimEnd().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(receipts, ["xeproj", "loose", "xeproj"].map(scenario => ({ runId: "run-a", scenario })));
});

test("an incomplete integration reporting configuration fails the host", async () => {
  await recordSmokeScenario("loose", {});
  await assert.rejects(recordSmokeScenario("loose", { XENON_TEST_RUN_ID: "run-a" }), /requires a run ID/);
  await assert.rejects(recordSmokeScenario("loose", { XENON_TEST_INTEGRATION_REPORT: "only.jsonl" }), /requires a run ID/);
  await assert.rejects(recordSmokeScenario("loose", {
    XENON_TEST_RUN_ID: "run-a", XENON_TEST_INTEGRATION_REPORT: "relative.jsonl"
  }), /absolute report path/);
});
