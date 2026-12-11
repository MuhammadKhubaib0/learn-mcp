// The Worker's configuration for the Cloudflare CLI (cf 1.x), converted from
// step 13's wrangler.jsonc with `cf migrate` and finished by hand. Every
// binding is step 14's OWN resource: nothing here is shared with step 13.
import { bindings, defineConfig, exports, triggers } from "cf/config";
// Imported (not a path string) so cf infers the Worker's exports, and
// ctx.exports.UserState is typed as a Durable Object namespace of UserState.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	// The second Cloudflare account (steps 11 on), so `cf` never deploys to the
	// first one by mistake.
	accountId: "b27bd3a5b4938633a03e8928a0c6a13d",
	worker: {
		name: "learn-mcp-step-14",
		// The day this step was created, in UTC (a local date ahead of UTC is
		// rejected). Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-11",
		entrypoint,
		observability: { enabled: true },
		// No `assets`: this Worker serves /mcp and the sign-in pages from code.
		// The widgets are inlined into ui:// resources, not served as files.

		triggers: [
			// The bulk-import consumer (step 12). Delivery is at least once, so the
			// consumer is idempotent (import ID + row number). A message that fails
			// 3 times, 30 seconds apart, goes to the dead-letter queue.
			triggers.queue({
				name: "learn-mcp-step-14-order-imports",
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxRetries: 3,
				retryDelay: 30,
				maxConcurrency: 2,
				deadLetterQueue: "learn-mcp-step-14-order-imports-dlq",
			}),
			// The dead-letter queue's own consumer: it re-checks the envelope and
			// marks the message's rows failed, so the import still finishes.
			triggers.queue({
				name: "learn-mcp-step-14-order-imports-dlq",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxRetries: 1,
				maxConcurrency: 1,
			}),
		],

		env: {
			// Plain settings, not secrets. BETTER_AUTH_URL is this Worker's public
			// origin; locally .dev.vars overrides it with http://localhost:8787.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-14.khubaibmuhammad464.workers.dev"),
			EMBEDDINGS: bindings.text("bge-m3"),
			// Required, never stored here: you set it yourself with
			// `npx cf workers secrets update BETTER_AUTH_SECRET` (and .dev.vars locally).
			BETTER_AUTH_SECRET: bindings.secret(),

			// Sign-in data only (Better Auth). Migrations: `--dir migrations` on
			// `cf d1 migrations apply`, in the auth:migrate scripts.
			DB: bindings.d1({ name: "learn-mcp-step-14-auth", id: "27b978aa-988a-4546-afae-1df06bb34bac" }),
			// Per-company settings cache (step 7).
			SETTINGS: bindings.kv({ id: "078f5f2851b24ff485acdf263b7b651f" }),

			// Neon through Hyperdrive, query caching off, as the connector role.
			// Locally, Miniflare reads CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>
			// from the process environment (see vitest.config.ts and .dev.vars).
			HYPERDRIVE: bindings.hyperdrive({ id: "1f1bf173161544b59c6172e8b04c714c" }),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "2e0ab56f971140b1b29406a871d0dbfc" }),

			// Embeddings for search by meaning (step 8): @cf/baai/bge-m3.
			AI: bindings.ai({}),

			// The import queue's producer (step 12): bulk_import_orders sends here.
			ORDER_IMPORTS: bindings.queue({ name: "learn-mcp-step-14-order-imports" }),

			// The year-end sales report (step 13). Kept as a binding (cf suggests
			// ctx.exports): the tests' introspectWorkflow() takes this binding.
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-14-sales-report",
				worker: "learn-mcp-step-14",
				exportName: "SalesReportWorkflow",
			}),
		},

		exports: {
			// Per-user state (step 11), SQLite storage. Reached through ctx.exports
			// (src/user-state.ts), named org:<orgId>:user:<userId> by tenantObjectName.
			UserState: exports.durableObject({ storage: "sqlite" }),
			// The name is unique in the account, so step 13's Workflow is separate.
			SalesReportWorkflow: exports.workflow({ name: "learn-mcp-step-14-sales-report" }),
		},
	},
});
