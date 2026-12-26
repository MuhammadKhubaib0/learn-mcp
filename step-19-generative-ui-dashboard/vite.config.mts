// Builds the Worker with Cloudflare's Vite plugin, which reads cloudflare.config.ts.
// (The widgets are built separately by scripts/build-widgets.ts, with configFile: false.)
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare()],
	resolve: {
		// Carried over from wrangler.jsonc's `alias` (step 9): some packages import
		// "zod/v4", and bundling that as a second copy of Zod crashed the deployed
		// Worker on load with "ZodLazy is not a constructor". In Zod 4, "zod/v4" and
		// "zod" are the same API, so send both through the one "zod".
		alias: { "zod/v4": "zod" },
	},
});
