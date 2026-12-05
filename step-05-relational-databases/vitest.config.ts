// Vitest runs the tests INSIDE the Workers runtime (workerd, through Miniflare),
// so the code under test behaves as it does when deployed, not as it would in Node.
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Read the D1 migration files here, in Node.js (the tests run in workerd, which
// can't read your disk). test/apply-migrations.ts then applies them to the
// tests' own throwaway D1 before any test runs.
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({
      // Reuse the Worker's own config: same entry point and settings.
      wrangler: { configPath: "./wrangler.jsonc" },
      // The workerd binary bundled with this plugin version supports dates only up
      // to 2026-11-24, a few days before wrangler.jsonc's date. Tests run on that
      // date; still past 2026-08-04, so Node.js compatibility stays on as in
      // production. Remove this line once the plugin's runtime catches up.
      miniflare: {
        compatibilityDate: "2026-11-24",
        // Test-only values, so tests never depend on your .dev.vars or touch
        // the real secret. The URL matches what the tests send requests to.
        bindings: {
          TEST_MIGRATIONS: migrations,
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
          BETTER_AUTH_URL: "http://localhost:8787",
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
