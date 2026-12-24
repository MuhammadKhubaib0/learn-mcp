// npm run rollback:staging -- --to <version-uuid> [--percent N --with <uuid>] [--dry-run]
// npm run rollback:production -- --to <version-uuid> --yes-production
// (step 18, prompt 6; RELEASE.md says when and how.)
//
// Plan (why it looks like this):
// 1. The rules live in rollback-args.ts (tested offline). This file only runs cf.
// 2. cf runs with node directly, from an argument array and without a shell, so
//    nothing can strip the double quotes from the versions JSON (the step 18
//    Hyperdrive lesson).
// 3. The script prints only the plan and cf's own output: no env values are
//    read here.
import { spawnSync } from "node:child_process";
import { SPAWN_OPTIONS, cfArgs, parseRollbackArgs } from "./rollback-args.ts";

let plan;
try {
  plan = parseRollbackArgs(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

console.log(`${plan.dryRun ? "Dry run: " : ""}${plan.worker} (${plan.mode}) -> ${plan.versions.map((v) => `${v.version_id} ${v.percentage}%`).join(", ")}`);
const run = spawnSync(process.execPath, ["node_modules/cf/bin/cf", ...cfArgs(plan)], SPAWN_OPTIONS);
if (run.error) console.error(run.error.message);
process.exitCode = run.status ?? 1;
