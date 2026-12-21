// Local-only values the tests read from env. `cf workers types` builds Env from
// cloudflare.config.ts alone, so it doesn't know these: they come from .dev.vars
// on your machine (and are absent in CI, where the live tests skip). Typed as
// plain strings, as `wrangler types` typed them before step 14. They are
// never bindings of the deployed Worker. Types only: nothing here runs.
declare namespace Cloudflare {
	interface Env {
		/** Owner DIRECT string for the shared tier's dev branch (migrations, test set-up). */
		MIGRATION_DATABASE_URL: string;
		/** Owner DIRECT string for the enterprise tier's dev branch. */
		ENTERPRISE_MIGRATION_DATABASE_URL: string;
		/** The connector string Miniflare uses for HYPERDRIVE locally. */
		CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: string;
		/** The connector string Miniflare uses for HYPERDRIVE_ENTERPRISE locally. */
		CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE: string;
	}
}
