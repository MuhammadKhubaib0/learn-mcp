// Vitest runs the tests INSIDE the Workers runtime (workerd, through Miniflare),
// so the code under test behaves as it does when deployed, not as it would in Node.
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Which env file the tests take their database from: .dev.vars (Neon's dev
// branch) by default. scripts/test-with.ts sets STOCKROOM_TEST_VARS to
// .dev.vars.staging before a release, or to "none" for the offline run. Any
// other value is refused, so the tests can never be pointed at production.
const VARS_FILE = process.env.STOCKROOM_TEST_VARS || ".dev.vars";
if (![".dev.vars", ".dev.vars.staging", "none"].includes(VARS_FILE)) {
  throw new Error(`vitest.config.ts: STOCKROOM_TEST_VARS may only be .dev.vars, .dev.vars.staging or none, not ${VARS_FILE}.`);
}

// The HYPERDRIVE binding, locally. Miniflare reads its connection string from
// the PROCESS environment (CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>),
// not from .dev.vars, and refuses to start without one. So copy just that one
// key from .dev.vars (written by `npm run db:connector`: the connector role on
// a test database). On a machine without it, a placeholder that is never dialled
// lets the tests start; the live tests see no real string and skip.
const HYPERDRIVE_LOCAL = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
const devVars = (() => {
  if (VARS_FILE === "none") return {} as Record<string, string>;
  try {
    return parseEnv(readFileSync(VARS_FILE, "utf8"));
  } catch {
    return {} as Record<string, string>;
  }
})();
// .dev.vars.staging calls the connector's string CONNECTOR_DATABASE_URL.
devVars[HYPERDRIVE_LOCAL] ||= devVars.CONNECTOR_DATABASE_URL ?? "";
process.env[HYPERDRIVE_LOCAL] ||= devVars[HYPERDRIVE_LOCAL] || "postgres://not-configured:none@localhost:5432/none";

// The database strings the live tests read from env. With cf (config: true) only
// the keys cloudflare.config.ts declares are there, so pass just these two (and
// never the real BETTER_AUTH_SECRET). Missing ones stay missing, so the live
// tests skip on a machine (or CI) without .dev.vars.
const LOCAL_DB_KEYS = ["MIGRATION_DATABASE_URL", HYPERDRIVE_LOCAL] as const;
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
      // Tests never reach Cloudflare.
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
          // A test-only key for sealing confirmations (src/confirm.ts).
          REQUEST_STATE_SECRET: "test-only-request-state-key-not-used-anywhere-real-0123",
          BETTER_AUTH_URL: "http://localhost:8787",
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
