// The Worker's configuration for the Cloudflare CLI (cf 1.x). One deployed
// environment for now, learn-mcp-step-21; staging comes with README prompt 7.
// Every binding is step 21's own: nothing is shared with an earlier step.
import { bindings, defineConfig } from "cf/config";
// Imported (not a path string) so cf infers the Worker's exports.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const name = "learn-mcp-step-21";

export default defineConfig({
	// The account for steps 20 and 21, so `cf` never deploys to another one by mistake.
	accountId: "0fdea6bc197d3ed6c58c81f3b45d205d",
	worker: {
		name,
		// The day this step was created, in UTC (a local date ahead of UTC is
		// rejected). Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-28",
		entrypoint,
		// Workers Logs and traces. `enabled` doesn't turn traces on while they are in
		// beta, so they are switched on here. Every request is kept (rate 1): the free
		// plan's 0.5 GB a day and 7 days are far more than this server needs.
		observability: {
			enabled: true,
			// The sign-in pages carry a signed request in the query string, so logs and
			// traces keep addresses without their query. Off by default.
			redactQueryString: true,
			logs: { enabled: true, headSamplingRate: 1, invocationLogs: true },
			traces: { enabled: true, headSamplingRate: 1 },
		},
		// No `assets`: this Worker serves /mcp and the sign-in pages from code.

		env: {
			// Plain settings, not secrets. BETTER_AUTH_URL is this Worker's public
			// origin; locally .dev.vars overrides it with http://localhost:8787.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-21.khubaib-mcp.workers.dev"),
			// The scope gate (src/scopes.ts): "enforce" refuses a call whose token lacks a scope.
			SCOPE_ENFORCEMENT: bindings.text("enforce"),
			// Required, never stored here: you set both yourself with
			// `cf workers secrets update <NAME>` (and .dev.vars locally).
			BETTER_AUTH_SECRET: bindings.secret(),
			// Seals confirmations (src/confirm.ts).
			REQUEST_STATE_SECRET: bindings.secret(),

			// Sign-in data only (Better Auth). Migrations: the auth:migrate scripts.
			DB: bindings.d1({ name: "learn-mcp-step-21-auth", id: "8caa4e9a-b589-4a8b-aa32-91f51242dc5d" }),

			// Neon (learn-mcp-inventory, production) through Hyperdrive, query caching
			// off, as the connector role.
			// Locally, Miniflare reads CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
			// from the process environment (see vitest.config.ts and .dev.vars).
			HYPERDRIVE: bindings.hyperdrive({ id: "1a1f0606f12a4746a0433fa7c6d1beaf" }),

			// Cloudflare's rate limiting is approximate and counted per location, which
			// is enough to slow a flood or a loop. Namespaces are shared across the
			// account, so these are step 21's own.
			// Per IP: signing up, signing in, using an invitation, registering an app.
			AUTH_LIMIT: bindings.rateLimit({ namespace: "2101", simple: { limit: 10, period: 60 } }),
			REGISTER_LIMIT: bindings.rateLimit({ namespace: "2102", simple: { limit: 5, period: 60 } }),
			// Per person in a company: every tool call (src/server.ts).
			USER_LIMIT: bindings.rateLimit({ namespace: "2103", simple: { limit: 60, period: 60 } }),
		},
	},
});
