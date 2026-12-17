// Runs before every test file (vitest.config.ts setupFiles): creates Better
// Auth's tables in the tests' throwaway D1, from the same migration files that
// wrangler d1 migrations apply uses, so tests and production share one schema.
// Already-applied migrations are skipped, so running it again is harmless.

import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// Step 10: make every retry visible (see test/live-retry.ts). For each FAILED
// attempt, one test_attempt_failed line with the attempt number and the error;
// when Vitest then runs the test again, one test_retry line. A test that passes
// only on attempt 2 or 3 therefore always shows why in the output.
import { beforeEach } from "vitest";

beforeEach(({ task, onTestFailed }) => {
  const attempt = (task.result?.retryCount ?? 0) + 1;
  const where = { test: task.name, file: task.file?.name };
  if (attempt > 1) console.warn(JSON.stringify({ event: "test_retry", ...where, attempt }));
  onTestFailed(({ task: failed }) => {
    const error = failed.result?.errors?.at(-1);
    console.warn(JSON.stringify({ event: "test_attempt_failed", ...where, attempt, error: (error?.message ?? "unknown").slice(0, 300) }));
  });
});
