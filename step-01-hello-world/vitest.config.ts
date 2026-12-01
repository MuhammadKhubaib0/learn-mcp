// Vitest runs the tests INSIDE the Workers runtime (workerd, through Miniflare),
// so the code under test behaves as it does when deployed, not as it would in Node.
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      // Reuse the Worker's own config: same entry point and settings.
      wrangler: { configPath: "./wrangler.jsonc" },
      // The workerd binary bundled with this plugin version supports dates only up
      // to 2026-11-24, a few days before wrangler.jsonc's date. Tests run on that
      // date; still past 2026-08-04, so Node.js compatibility stays on as in
      // production. Remove this line once the plugin's runtime catches up.
      miniflare: { compatibilityDate: "2026-11-24" },
    }),
  ],
});
