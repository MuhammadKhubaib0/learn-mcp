// The Worker's configuration for the Cloudflare CLI (cf 1.x), converted from
// step 13's wrangler.jsonc with `cf migrate` and finished by hand. Every
// binding is step 15's OWN resource: nothing here is shared with step 14.
import { bindings, defineConfig, exports, triggers } from "cf/config";
// Imported (not a path string) so cf infers the Worker's exports, and
// ctx.exports.UserState is typed as a Durable Object namespace of UserState.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	// The second Cloudflare account (steps 11 on), so `cf` never deploys to the
	// first one by mistake.
	accountId: "b27bd3a5b4938633a03e8928a0c6a13d",
	worker: {
		name: "learn-mcp-step-15",
		// The day this step was created, in UTC (a local date ahead of UTC is
		// rejected). Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-12",
		entrypoint,
		observability: { enabled: true },
		// No `assets`: this Worker serves /mcp and the sign-in pages from code.
		// The widgets are inlined into ui:// resources, not served as files.

		triggers: [
			// The bulk-import consumer (step 12). Delivery is at least once, so the
			// consumer is idempotent (import ID + row number). A message that fails
			// 3 times, 30 seconds apart, goes to the dead-letter queue.
			triggers.queue({
				name: "learn-mcp-step-15-order-imports",
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxRetries: 3,
				retryDelay: 30,
				maxConcurrency: 2,
				deadLetterQueue: "learn-mcp-step-15-order-imports-dlq",
			}),
			// The dead-letter queue's own consumer: it re-checks the envelope and
			// marks the message's rows failed, so the import still finishes.
			triggers.queue({
				name: "learn-mcp-step-15-order-imports-dlq",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxRetries: 1,
				maxConcurrency: 1,
			}),
			// Step 15: the events queue. One consumer does two kinds of message:
			// "publish" (fan an outbox event out to the company's subscriptions)
			// and "deliver" (POST one event to one webhook). Delivery is at least
			// once; the CompanyEvents object records what was delivered, so a
			// redelivered message doesn't POST twice. 3 failures -> dead letters.
			triggers.queue({
				name: "learn-mcp-step-15-events",
				maxBatchSize: 10,
				maxBatchTimeout: 2,
				maxRetries: 3,
				retryDelay: 30,
				maxConcurrency: 2,
				deadLetterQueue: "learn-mcp-step-15-events-dlq",
			}),
			// Dead letters: recorded on the subscription (lastError), then dropped.
			triggers.queue({
				name: "learn-mcp-step-15-events-dlq",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxRetries: 1,
				maxConcurrency: 1,
			}),
			// Step 15: no cron trigger. An every-minute sweep would keep both Neon
			// computes awake all day. Each company's CompanyEvents alarm checks its
			// outbox only after a write that can make events (src/company-events.ts).
		],

		env: {
			// Plain settings, not secrets. BETTER_AUTH_URL is this Worker's public
			// origin; locally .dev.vars overrides it with http://localhost:8787.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-15.khubaibmuhammad464.workers.dev"),
			EMBEDDINGS: bindings.text("bge-m3"),
			// Required, never stored here: you set it yourself with
			// `npx cf workers secrets update BETTER_AUTH_SECRET` (and .dev.vars locally).
			BETTER_AUTH_SECRET: bindings.secret(),

			// Sign-in data only (Better Auth). Migrations: `--dir migrations` on
			// `cf d1 migrations apply`, in the auth:migrate scripts.
			DB: bindings.d1({ name: "learn-mcp-step-15-auth", id: "63e49849-22e8-4f3b-84d1-9cb9da6f28a3" }),
			// Per-company settings cache (step 7).
			SETTINGS: bindings.kv({ id: "1c8ca5bb36404872b88f882908b6f007" }),

			// Neon through Hyperdrive, query caching off, as the connector role.
			// Locally, Miniflare reads CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>
			// from the process environment (see vitest.config.ts and .dev.vars).
			HYPERDRIVE: bindings.hyperdrive({ id: "48793dae8882439787c55ef359fe8333" }),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "7f554267897a4df49ad0b69040d431f9" }),

			// Embeddings for search by meaning (step 8): @cf/baai/bge-m3.
			AI: bindings.ai({}),

			// The import queue's producer (step 12): bulk_import_orders sends here.
			ORDER_IMPORTS: bindings.queue({ name: "learn-mcp-step-15-order-imports" }),
			// Step 15: the events queue's producer (create_order, submit_draft,
			// the import consumer and the CompanyEvents safety net send here).
			EVENTS: bindings.queue({ name: "learn-mcp-step-15-events" }),

			// The year-end sales report (step 13). Kept as a binding (cf suggests
			// ctx.exports): the tests' introspectWorkflow() takes this binding.
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-15-sales-report",
				worker: "learn-mcp-step-15",
				exportName: "SalesReportWorkflow",
			}),
		},

		exports: {
			// Per-user state (step 11), SQLite storage. Reached through ctx.exports
			// (src/user-state.ts), named org:<orgId>:user:<userId> by tenantObjectName.
			UserState: exports.durableObject({ storage: "sqlite" }),
			// Step 15: one object per company, named org:<orgId> by tenantObjectName
			// (scope "company"), holding that company's event subscriptions.
			CompanyEvents: exports.durableObject({ storage: "sqlite" }),
			// The name is unique in the account, so step 13's Workflow is separate.
			SalesReportWorkflow: exports.workflow({ name: "learn-mcp-step-15-sales-report" }),
		},
	},
});
