// The Worker's configuration for the Cloudflare CLI (cf 1.x). Step 18: ONE file,
// three modes, selected with --mode (https://developers.cloudflare.com/cf/projects/#modes):
//   production  -> Worker learn-mcp-step-18          (its own D1, KV, Hyperdrive, queues, Workflow)
//   staging     -> Worker learn-mcp-step-18-staging  (the same, all separate from production)
//   development / test -> local only (cf dev, Vitest): IDs that exist nowhere in
//                  the account, so an accidental deploy in this mode fails instead
//                  of binding to staging's or production's data.
// No mode stops with an error: a bare `cf deploy` or `cf build` (which Vite
// would treat as production) can't pick an environment. A deploy must say where it goes.
// Every binding is step 18's own, on the third Cloudflare account; nothing is
// shared with step 16 or 17, and staging shares nothing with production.
import { bindings, defineConfig, exports, triggers } from "cf/config";
// Imported (not a path string) so cf infers the Worker's exports, and
// ctx.exports.UserState is typed as a Durable Object namespace of UserState.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

type Stage = "production" | "staging" | "development";

// What differs between environments. Everything else below is the same in all three.
const STAGES = {
	production: {
		worker: "learn-mcp-step-18",
		authUrl: "https://learn-mcp-step-18.kmtmf54mvm.workers.dev",
		d1: { name: "learn-mcp-step-18-auth", id: "c4600fc7-6c9c-48dd-a757-8eee1a8d5092" },
		kv: "dc7adf9479f549748e44cd3296257820",
		hyperdrive: "4f8477f53abf4a6e96122ecf954a8960",
		hyperdriveEnterprise: "451905eba5f44199b76d31f8ab9211f0",
		// Rate-limit namespaces are shared across the account: each Worker has its own.
		authLimit: "1801",
		registerLimit: "1802",
	},
	staging: {
		worker: "learn-mcp-step-18-staging",
		authUrl: "https://learn-mcp-step-18-staging.kmtmf54mvm.workers.dev",
		d1: { name: "learn-mcp-step-18-staging-auth", id: "1a38e83f-b7ed-4f37-9076-10a18ac5834f" },
		kv: "e990ffd92a1d477f9a64de808497be59",
		hyperdrive: "5ac7e3f105f14ad597bb48b45e943b0d",
		hyperdriveEnterprise: "cf6e696e7608483a94375667a317c59c",
		authLimit: "1811",
		registerLimit: "1812",
	},
	// Local only. Locally D1 and KV are simulated and Hyperdrive dials the
	// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_* lines in .dev.vars (step-18-dev
	// branches), so these IDs are never looked up. They exist nowhere in the account.
	development: {
		worker: "learn-mcp-step-18-dev",
		authUrl: "http://localhost:8787",
		d1: { name: "learn-mcp-step-18-dev-auth", id: "00000000-0000-4000-8000-000000000018" },
		kv: "00000000000000000000000000000018",
		hyperdrive: "00000000000000000000000000000018",
		hyperdriveEnterprise: "00000000000000000000000000000019",
		authLimit: "1821",
		registerLimit: "1822",
	},
} as const;

// Was --mode written on the command line? cf builds through Vite, and Vite
// defaults the mode to "production" when building, so a bare `cf deploy` or
// `cf build` arrives here as "production" too. Production must be asked for.
const modeGiven = process.argv.some((arg) => arg === "--mode" || arg.startsWith("--mode="));

function stageOf(mode: string | undefined): Stage {
	if (mode === "production" && !modeGiven) {
		throw new Error(
			'cloudflare.config.ts: no --mode given, and Vite defaulted to "production". ' +
				"Pass --mode staging or --mode production explicitly.",
		);
	}
	if (mode === "production" || mode === "staging") return mode;
	// Vite's dev server says "development"; the Vitest integration says "test".
	if (mode === "development" || mode === "test") return "development";
	throw new Error(
		`cloudflare.config.ts: unknown mode ${JSON.stringify(mode)}. ` +
			"Pass --mode staging or --mode production (or development locally).",
	);
}

export default defineConfig(({ mode }) => {
	const stage = STAGES[stageOf(mode)];
	const name = stage.worker;
	return {
	// The third Cloudflare account (steps 16 on), so `cf` never deploys to another one by mistake.
	accountId: "e1139bddde18b3535808eb87e70ed2db",
	worker: {
		name,
		// The day this step was created, in UTC (a local date ahead of UTC is
		// rejected). Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-20",
		entrypoint,
		// Step 17: Workers Logs (on since step 1) and traces. Traces aren't turned on
		// by `enabled` while tracing is in beta, so they are switched on here. Every
		// invocation is sampled (headSamplingRate 1): on the free plan logs and traces
		// share 0.5 GB of ingestion a day and are kept 7 days, far more than this
		// server's traffic needs. Lower the rate if a busy client gets near it.
		observability: {
			enabled: true,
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
			BETTER_AUTH_URL: bindings.text(stage.authUrl),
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

			// Sign-in data only (Better Auth). Migrations: `--dir migrations` on
			// `cf d1 migrations apply`, in the auth:migrate scripts.
			DB: bindings.d1({ name: stage.d1.name, id: stage.d1.id }),
			// Per-company settings cache (step 7).
			SETTINGS: bindings.kv({ id: stage.kv }),

			// Neon through Hyperdrive, query caching off, as the connector role.
			// Locally, Miniflare reads CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>
			// from the process environment (see vitest.config.ts and .dev.vars).
			HYPERDRIVE: bindings.hyperdrive({ id: stage.hyperdrive }),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: stage.hyperdriveEnterprise }),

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
			// (step 16 uses 1601/1602, step 17 1701/1702); each step 18 environment has its own pair.
			AUTH_LIMIT: bindings.rateLimit({ namespace: stage.authLimit, simple: { limit: 10, period: 60 } }),
			REGISTER_LIMIT: bindings.rateLimit({ namespace: stage.registerLimit, simple: { limit: 5, period: 60 } }),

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
			// The name is unique in the account, so each environment's Workflow is separate.
			SalesReportWorkflow: exports.workflow({ name: `${name}-sales-report` }),
		},
	},
};
});
