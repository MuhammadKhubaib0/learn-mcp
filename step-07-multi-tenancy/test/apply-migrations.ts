// Runs before every test file (vitest.config.ts setupFiles): creates Better
// Auth's tables in the tests' throwaway D1, from the same migration files that
// wrangler d1 migrations apply uses, so tests and production share one schema.
// Already-applied migrations are skipped, so running it again is harmless.

import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
