// The Worker's configuration for the Cloudflare CLI (cf 1.x). Step 20 has ONE
// deployed environment, learn-mcp-step-20, as in step 17. (Step 18's staging and
// production modes stay in step 18.) Every binding is step 20's own, on a new
// Cloudflare account (steps 20 and 21); nothing is shared with earlier steps.
import { bindings, defineConfig, exports, triggers } from "cf/config";
// Imported (not a path string) so cf infers the Worker's exports, and
// ctx.exports.UserState is typed as a Durable Object namespace of UserState.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's name; its queues and Workflow are named after it.
const name = "learn-mcp-step-20";

export default defineConfig({
	// The account for steps 20 and 21, so `cf` never deploys to another one by mistake.
	accountId: "0fdea6bc197d3ed6c58c81f3b45d205d",
	worker: {
		name,
		// The day this step was created, in UTC (a local date ahead of UTC is
		// rejected). Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-27",
		entrypoint,
		// Step 17: Workers Logs (on since step 1) and traces. Traces aren't turned on
		// by `enabled` while tracing is in beta, so they are switched on here. Every
		// invocation is sampled (headSamplingRate 1): on the free plan logs and traces
		// share 0.5 GB of ingestion a day and are kept 7 days, far more than this
		// server's traffic needs. Lower the rate if a busy client gets near it.
		observability: {
			enabled: true,
			// Step 20: an upgrade link carries its sealed token in the query string, so
			// logs and traces keep addresses without their query. Off by default.
			redactQueryString: true,
			logs: { enabled: true, headSamplingRate: 1, invocationLogs: true },
			traces: { enabled: true, headSamplingRate: 1 },
		},
		// No `assets`: this Worker serves /mcp and the sign-in pages from code.
		// The widgets are inlined into ui:// resources, not served as files.

		triggers: [
			// The bulk-import consumer (step 12). Delivery is at least once, so the
			// consumer is idempotent (import ID + row number). A message that fails
			// 3 times, 30 seconds apart, goes to the dead-letter queue.
			triggers.queue({
				name: `${name}-order-imports`,
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxRetries: 3,
				retryDelay: 30,
				maxConcurrency: 2,
				deadLetterQueue: `${name}-order-imports-dlq`,
			}),
			// The dead-letter queue's own consumer: it re-checks the envelope and
			// marks the message's rows failed, so the import still finishes.
			triggers.queue({
				name: `${name}-order-imports-dlq`,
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
				name: `${name}-events`,
				maxBatchSize: 10,
				maxBatchTimeout: 2,
				maxRetries: 3,
				retryDelay: 30,
				maxConcurrency: 2,
				deadLetterQueue: `${name}-events-dlq`,
			}),
			// Dead letters: recorded on the subscription (lastError), then dropped.
			triggers.queue({
				name: `${name}-events-dlq`,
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
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-20.khubaib-mcp.workers.dev"),
			EMBEDDINGS: bindings.text("bge-m3"),
			// Step 16: the scope gate's mode (src/scopes.ts). "report" logs a missing
			// scope and lets the call run; "enforce" refuses it with 403
			// insufficient_scope. Report first: tokens issued before the scopes
			// existed don't carry them, so Claude and ChatGPT must reconnect. Switch
			// to "enforce" once both clients' new tokens show all three scopes.
			SCOPE_ENFORCEMENT: bindings.text("enforce"),
			// Required, never stored here: you set it yourself with
			// `npx cf workers secrets update BETTER_AUTH_SECRET` (and .dev.vars locally).
			BETTER_AUTH_SECRET: bindings.secret(),
			// Step 16: seals confirmation requestState and fallback tokens
			// (src/confirm.ts, HMAC-SHA256). Set it the same way as BETTER_AUTH_SECRET.
			REQUEST_STATE_SECRET: bindings.secret(),
			// Step 20, test mode only: the API key and the webhook's signing secret
			// (src/stripe.ts). Set the same way.
			STRIPE_SECRET_KEY: bindings.secret(),
			STRIPE_WEBHOOK_SECRET: bindings.secret(),

			// Sign-in data only (Better Auth). Migrations: `--dir migrations` on
			// `cf d1 migrations apply`, in the auth:migrate scripts.
			DB: bindings.d1({ name: "learn-mcp-step-20-auth", id: "eedea20c-2ac2-4fa4-b5e5-2764d69687e3" }),
			// Per-company settings cache (step 7).
			SETTINGS: bindings.kv({ id: "4940836a5d6f49b3a7790275fa46f012" }),

			// Neon through Hyperdrive, query caching off, as the connector role.
			// Locally, Miniflare reads CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>
			// from the process environment (see vitest.config.ts and .dev.vars).
			HYPERDRIVE: bindings.hyperdrive({ id: "84d64d658c814ec39d8e16d157269aaa" }),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "481c9be715454d719f5ab6055960eaee" }),

			// Embeddings for search by meaning (step 8): @cf/baai/bge-m3.
			AI: bindings.ai({}),

			// The import queue's producer (step 12): bulk_import_orders sends here.
			ORDER_IMPORTS: bindings.queue({ name: `${name}-order-imports` }),
			// Step 15: the events queue's producer (create_order, submit_draft,
			// the import consumer and the CompanyEvents safety net send here).
			EVENTS: bindings.queue({ name: `${name}-events` }),
			// Step 16 (risk R11): per-IP limits on signing up, signing in and
			// registering an app, which come before there's a user to limit.
			// Cloudflare's rate limiting is approximate and counted per location,
			// which is enough to slow a flood; it costs no Durable Object requests.
			// Namespaces are shared across the account, so each step has its own
			// (step 16 uses 1601/1602, step 17 1701/1702, step 18 1801 to 1822, step 19 1901/1902).
			AUTH_LIMIT: bindings.rateLimit({ namespace: "2001", simple: { limit: 10, period: 60 } }),
			REGISTER_LIMIT: bindings.rateLimit({ namespace: "2002", simple: { limit: 5, period: 60 } }),

			// The year-end sales report (step 13). Kept as a binding (cf suggests
			// ctx.exports): the tests' introspectWorkflow() takes this binding.
			SALES_REPORT: bindings.workflow({
				name: `${name}-sales-report`,
				worker: name,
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
			// Step 20: one object per company, named org:<orgId>, counting its calls this month.
			CompanyUsage: exports.durableObject({ storage: "sqlite" }),
			// The name is unique in the account, so each step's Workflow is separate.
			SalesReportWorkflow: exports.workflow({ name: `${name}-sales-report` }),
		},
	},
});
