// npm run evals:export-tools (step 18, prompt 4): writes evals/tools.json, what
// a client sees from THIS build (the tools/list answer and the server
// instructions), for the choice-only evals in CI.
//
// Plan (why it looks like this):
// 1. The export is made by test/export-tools.test.ts, inside the Workers
//    runtime, against createServer() in memory: no database, no sign-in.
// 2. That runtime can't write files, so the test hands the export over as
//    Vitest task meta, which the JSON reporter writes out. This script runs
//    the test with that reporter into a temporary file, reads the meta back,
//    checks it with the gate's own parseToolsExport, and writes evals/tools.json.
// 3. Any failure (the test failed, no meta, a broken export) stops with exit 1:
//    the gate must never score against a missing or partial tool list.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseToolsExport } from "./eval-gate.ts";

const OUT = "evals/tools.json";
const dir = mkdtempSync(join(tmpdir(), "stockroom-tools-"));
const report = join(dir, "report.json");

try {
  const run = spawnSync(process.execPath, [
    "node_modules/vitest/vitest.mjs", "run", "test/export-tools.test.ts",
    "--reporter=json", `--outputFile.json=${report}`,
  ], { stdio: ["ignore", "ignore", "inherit"] });
  if (run.status !== 0) throw new Error(`test/export-tools.test.ts failed (exit ${run.status}); run it on its own to see why.`);

  type Report = { testResults: Array<{ assertionResults: Array<{ meta?: Record<string, unknown> }> }> };
  const parsed = JSON.parse(readFileSync(report, "utf8")) as Report;
  const meta = parsed.testResults.flatMap((f) => f.assertionResults).map((a) => a.meta?.toolsExport).find((m) => m !== undefined);
  if (!meta) throw new Error("the test passed but handed over no export (task meta toolsExport is missing).");

  const exported = parseToolsExport(meta);
  writeFileSync(OUT, `${JSON.stringify(exported, null, 2)}\n`);
  console.log(`Wrote ${OUT}: ${exported.tools.length} tools and the server instructions from ${exported.server.name} ${exported.server.version}.`);
} catch (error) {
  console.error(`Tools export failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
