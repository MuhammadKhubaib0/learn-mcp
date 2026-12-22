// npm run test:staging (step 18, prompt 4): the cross-tenant suite against
// STAGING's Neon branches, before a production release. Runs on your computer
// only, never in CI: it needs staging's owner strings, and no CI holds an
// owner string (NOTES.md, the incident note).
//
// Plan (why it looks like this):
// 1. The same tests, the same code, run locally (Miniflare: a local D1 for
//    sign-in, local Durable Objects and queues), but with the business
//    database pointed at the step-18-staging branches: the connector as
//    stockroom_app, the set-up as the owner. So it proves staging's real
//    migrations, row-level security and roles isolate companies.
// 2. What it does to staging: it signs up NEW test companies (in the local
//    D1, so they can never sign in to staging) and writes their rows. Its
//    clean-up hooks then DELETE those test companies' rows, and only theirs
//    (every delete is "where org_id = <a company the test created>"). The
//    real staging companies A and B are never touched.
// 3. vitest.config.ts accepts only .dev.vars or .dev.vars.staging, so this can
//    never be pointed at production.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

if (!existsSync(".dev.vars.staging")) {
  console.error("No .dev.vars.staging here: run this from step-18-deploy-and-test, with staging set up (NOTES.md).");
  process.exit(2);
}
const files = process.argv.slice(2).length ? process.argv.slice(2) : ["test/tenancy/cross-tenant.test.ts"];
const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", ...files], {
  stdio: "inherit",
  env: { ...process.env, STOCKROOM_TEST_VARS: ".dev.vars.staging" },
});
process.exit(result.status ?? 1);
