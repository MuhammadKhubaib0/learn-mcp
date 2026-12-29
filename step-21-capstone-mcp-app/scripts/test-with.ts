// Runs the tests with a chosen database (README prompt 7):
//   npm run test:offline   -> none: the tests that need a database skip (as in CI's first job)
//   npm run test:staging   -> the cross-company suite on Neon's STAGING branch, before
//                             a production release. At home only: CI holds no owner string.
//
// The code runs locally either way (Miniflare, with its own throwaway D1), so
// nobody signs up on the real staging server. On staging the suite adds rows for
// new invented companies and deletes nothing. vitest.config.ts refuses any other
// env file, so this can't be pointed at production.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const [target, ...files] = process.argv.slice(2);
if (target !== "none" && target !== "staging") {
  console.error("Usage: node scripts/test-with.ts none|staging [test files]");
  process.exit(2);
}
const vars = target === "staging" ? ".dev.vars.staging" : "none";
if (target === "staging" && !existsSync(vars)) {
  // Without it every live test would skip, which must not look like a pass.
  console.error("No .dev.vars.staging here, so there is no staging database to test.");
  process.exit(2);
}
const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--silent=false", ...files], {
  stdio: "inherit",
  env: { ...process.env, STOCKROOM_TEST_VARS: vars },
});
process.exit(result.status ?? 1);
