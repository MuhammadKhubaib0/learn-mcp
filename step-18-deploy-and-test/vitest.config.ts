// Vitest runs the tests INSIDE the Workers runtime (workerd, through Miniflare),
// so the code under test behaves as it does when deployed, not as it would in Node.
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The HYPERDRIVE binding, locally. Miniflare reads its connection string from
// the PROCESS environment (CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>),
// not from .dev.vars, and refuses to start without one. So copy just that one
// key from .dev.vars (written by `npm run db:connector`: the connector role on
// step-18-dev). On a machine without it, a placeholder that is never dialled
// lets the tests start; the live tests see no real string and skip.
const HYPERDRIVE_LOCAL = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
// The enterprise tier's database (the learn-mcp-enterprise project's dev
// branch), for the router and cross-tenant tests. Same rule: a placeholder
// when it isn't set up, and the tests that need it skip.
const HYPERDRIVE_ENTERPRISE_LOCAL = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE";
// Which env file: .dev.vars (step-18-dev) by default. Step 18's `npm run
// test:staging` (scripts/test-staging.ts) sets STOCKROOM_TEST_VARS to
// .dev.vars.staging, to run the cross-tenant suite against STAGING's Neon data
// and roles before a production release. Any other file is refused, so the
// tests can never be pointed at production.
const VARS_FILE = process.env.STOCKROOM_TEST_VARS || ".dev.vars";
if (VARS_FILE !== ".dev.vars" && VARS_FILE !== ".dev.vars.staging") {
  throw new Error(`vitest.config.ts: STOCKROOM_TEST_VARS may only be .dev.vars or .dev.vars.staging, not ${VARS_FILE}.`);
}
const devVars = (() => {
  try {
    return parseEnv(readFileSync(VARS_FILE, "utf8"));
  } catch {
    return {} as Record<string, string>;
  }
})();
// .dev.vars.staging names the connector strings CONNECTOR_DATABASE_URL and
// ENTERPRISE_CONNECTOR_DATABASE_URL (they feed Hyperdrive, not the tests), so
// fall back to those: the tests then reach staging as stockroom_app, the same
// role the deployed Worker uses.
process.env[HYPERDRIVE_LOCAL] ||= devVars[HYPERDRIVE_LOCAL] || devVars.CONNECTOR_DATABASE_URL || "postgres://not-configured:none@localhost:5432/none";
process.env[HYPERDRIVE_ENTERPRISE_LOCAL] ||= devVars[HYPERDRIVE_ENTERPRISE_LOCAL] || devVars.ENTERPRISE_CONNECTOR_DATABASE_URL || "postgres://not-configured:none@localhost:5432/none";
devVars[HYPERDRIVE_LOCAL] ||= devVars.CONNECTOR_DATABASE_URL ?? "";
devVars[HYPERDRIVE_ENTERPRISE_LOCAL] ||= devVars.ENTERPRISE_CONNECTOR_DATABASE_URL ?? "";

// The local-only database strings the live tests read from env. Wrangler's
// test pool loaded all of .dev.vars into env; with cf (config: true) only the
// keys cloudflare.config.ts declares are there, so pass just these four (and
// never the real BETTER_AUTH_SECRET). Missing ones stay missing, so the live
// tests skip on a machine (or CI) without .dev.vars, as before.
const LOCAL_DB_KEYS = [
  "MIGRATION_DATABASE_URL",
  "ENTERPRISE_MIGRATION_DATABASE_URL",
  HYPERDRIVE_LOCAL,
  HYPERDRIVE_ENTERPRISE_LOCAL,
] as const;
const localDbBindings = Object.fromEntries(
  LOCAL_DB_KEYS.filter((k) => /^postgres(ql)?:\/\//.test(devVars[k] ?? "")).map((k) => [k, devVars[k]!]),
);

// Read the D1 migration files here, in Node.js (the tests run in workerd, which
// can't read your disk). test/apply-migrations.ts then applies them to the
// tests' own throwaway D1 before any test runs.
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({
      // Reuse the Worker's own cloudflare.config.ts: same entry point and settings.
      config: true,
      // No remote bindings in tests. The AI binding would otherwise reach
      // Cloudflare (it has no local version), needing a login and the network
      // and spending the free allowance. Tests embed with EMBEDDINGS="test".
      remoteBindings: false,
      // The workerd binary bundled with this plugin version supports dates only up
      // to 2026-11-24, a few days before cloudflare.config.ts's date. Tests run on that
      // date; still past 2026-08-04, so Node.js compatibility stays on as in
      // production. Remove this line once the plugin's runtime catches up.
      miniflare: {
        compatibilityDate: "2026-11-24",
        // Test-only values, so tests never depend on your .dev.vars or touch
        // the real secret. The URL matches what the tests send requests to.
        bindings: {
          ...localDbBindings,
          TEST_MIGRATIONS: migrations,
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
          // Step 16: a test-only key for sealing confirmations (src/confirm.ts).
          REQUEST_STATE_SECRET: "test-only-request-state-key-not-used-anywhere-real-0123",
          BETTER_AUTH_URL: "http://localhost:8787",
          // The deterministic, offline test embedder (src/embed-core.ts).
          EMBEDDINGS: "test",
          // Step 16: tests run the scope gate in ENFORCE mode (the stricter one),
          // so every live test proves it works with properly scoped tokens. The
          // deployed Worker starts in "report" mode (cloudflare.config.ts).
          SCOPE_ENFORCEMENT: "enforce",
        },
      },
    }),
  ],
  test: {
    // Runs before each test file: creates Better Auth's tables in the test D1.
    setupFiles: ["./test/apply-migrations.ts"],
    // Each test file starts its own workerd. Starting several at once on a slower
    // machine made the first test in each file take 8 to 17 seconds and fail with
    // "timed out", although the code was fine. One file at a time is faster
    // overall (about 12 seconds instead of 56) and keeps first tests near 2 seconds.
    fileParallelism: false,
    // Vitest's default is 5 seconds; 15 leaves room for a slow cold start, and a
    // real hang still fails, just a little later.
    testTimeout: 15_000,
  },
});
