// The Worker's configuration for the Cloudflare CLI (cf 1.x). One file, three
// modes, chosen with --mode:
//   production  -> Worker learn-mcp-step-21          (its own D1, Hyperdrive and secrets)
//   staging     -> Worker learn-mcp-step-21-staging  (the same, all separate)
//   development / test -> local only (cf dev, Vitest): IDs that exist nowhere in
//                  the account, so a deploy in this mode fails instead of
//                  reaching staging's or production's data.
// No --mode stops with an error, so a deploy always says where it goes.
// Nothing is shared with an earlier step, or between staging and production
// (test/environments.test.ts).
import { bindings, defineConfig } from "cf/config";
// Imported (not a path string) so cf infers the Worker's exports.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

type Stage = "production" | "staging" | "development";

// What differs between environments. Everything else below is the same in all three.
// Rate-limit namespaces are shared across the account, so each Worker has its own.
const STAGES = {
	production: {
		worker: "learn-mcp-step-21",
		authUrl: "https://learn-mcp-step-21.khubaib-mcp.workers.dev",
		d1: { name: "learn-mcp-step-21-auth", id: "8caa4e9a-b589-4a8b-aa32-91f51242dc5d" },
		hyperdrive: "1a1f0606f12a4746a0433fa7c6d1beaf",
		authLimit: "2101",
		registerLimit: "2102",
		userLimit: "2103",
	},
	staging: {
		worker: "learn-mcp-step-21-staging",
		authUrl: "https://learn-mcp-step-21-staging.khubaib-mcp.workers.dev",
		d1: { name: "learn-mcp-step-21-staging-auth", id: "80b022e8-9f9b-4ccf-b376-34fcddd35048" },
		hyperdrive: "34bba5af33a24dc39e1d268cc01659cf",
		authLimit: "2111",
		registerLimit: "2112",
		userLimit: "2113",
	},
	// Local only: D1 is simulated, and Hyperdrive dials the local string in
	// .dev.vars (Neon's dev branch), so these IDs are never looked up.
	development: {
		worker: "learn-mcp-step-21-dev",
		authUrl: "http://localhost:8787",
		d1: { name: "learn-mcp-step-21-dev-auth", id: "00000000-0000-4000-8000-000000000021" },
		hyperdrive: "00000000000000000000000000000021",
		authLimit: "2121",
		registerLimit: "2122",
		userLimit: "2123",
	},
} as const;

// Vite defaults the mode to "production" when building, so a bare `cf deploy`
// arrives here as "production" too. Production must be asked for in words.
const modeGiven = process.argv.some((arg) => arg === "--mode" || arg === "-m" || arg.startsWith("--mode="));

function stageOf(mode: string | undefined): Stage {
	if (mode === "production" && !modeGiven) {
		throw new Error("cloudflare.config.ts: no --mode given. Pass --mode staging or --mode production.");
	}
	if (mode === "production" || mode === "staging") return mode;
	// Vite's dev server says "development"; the Vitest integration says "test".
	if (mode === "development" || mode === "test") return "development";
	throw new Error(`cloudflare.config.ts: unknown mode ${JSON.stringify(mode)}. Pass --mode staging or --mode production.`);
}

export default defineConfig(({ mode }) => {
	const stage = STAGES[stageOf(mode)];
	return {
	// The account for steps 20 and 21, so `cf` never deploys to another one by mistake.
	accountId: "0fdea6bc197d3ed6c58c81f3b45d205d",
	worker: {
		name: stage.worker,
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
			BETTER_AUTH_URL: bindings.text(stage.authUrl),
			// The scope gate (src/scopes.ts): "enforce" refuses a call whose token lacks a scope.
			SCOPE_ENFORCEMENT: bindings.text("enforce"),
			// Required, never stored here, and different in each environment. They
			// live on the Worker (and in .dev.vars locally). SECURITY.md section 6.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Seals confirmations (src/confirm.ts).
			REQUEST_STATE_SECRET: bindings.secret(),

			// Sign-in data only (Better Auth). Migrations: the auth:migrate scripts.
			DB: bindings.d1(stage.d1),

			// Neon (learn-mcp-inventory, this environment's branch) through Hyperdrive, query caching
			// off, as the connector role.
			// Locally, Miniflare reads CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
			// from the process environment (see vitest.config.ts and .dev.vars).
			HYPERDRIVE: bindings.hyperdrive({ id: stage.hyperdrive }),

			// Cloudflare's rate limiting is approximate and counted per location, which
			// is enough to slow a flood or a loop. Namespaces are shared across the
			// account, so each environment has its own.
			// Per IP: signing up, signing in, using an invitation, registering an app.
			AUTH_LIMIT: bindings.rateLimit({ namespace: stage.authLimit, simple: { limit: 10, period: 60 } }),
			REGISTER_LIMIT: bindings.rateLimit({ namespace: stage.registerLimit, simple: { limit: 5, period: 60 } }),
			// Per person in a company: every tool call (src/server.ts).
			USER_LIMIT: bindings.rateLimit({ namespace: stage.userLimit, simple: { limit: 60, period: 60 } }),
		},
	},
	};
});
