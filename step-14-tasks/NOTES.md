# Step 14 notes: Long-Running Work with MCP Tasks

**Live server:** not deployed yet.

## Setup: step 14 as its own step

I copied step 13 by following "Copying a step" in AGENTS.md, so step 14 deploys as `learn-mcp-step-14` beside the earlier steps and shares none of their resources.

- **Copied:** 140 files, including `.dev.vars.example` and `.dev.vars.ai` (git-ignored, copied without opening it).
- **Not copied:** `README.md`, `NOTES.md`, the screenshots, `.dev.vars`, `.dev.vars.step-13`, `node_modules/`, `.wrangler/`, `widgets/dist/` and `src/*.generated.ts`.
- **Renamed:** 106 replacements in 34 files, covering:
  - the Worker and server name, `package.json` and the lockfile;
  - the `:step-14` scripts that read `.dev.vars.step-14`;
  - `step-14-dev` and `BETTER_AUTH_URL`;
  - the Workflow `learn-mcp-step-14-sales-report`, and the queues `learn-mcp-step-14-order-imports` and `-dlq`.
- **Kept as they were:**
  - comments that say a feature came "(step 13)", because they record history;
  - every file in `db/migrations/`, because `migrate.ts` checks their checksums.
- **The plain copy was committed first** (`ebd09d7`), because `cf migrate` refuses to run while `git status` shows changes.

## Moving step 14 from Wrangler to the Cloudflare CLI (`cf`)

The bootcamp moved from Wrangler to the Cloudflare CLI after step 13, so step 14 is the first of my steps on `cf`. Steps 1 to 13 stay on Wrangler and were not touched.

- **Node had to be upgraded.** `cf` 1.1.0 needs Node `^22.23.0 || ^24.22.0 || ^26.12.0`.
  - On Node 24.12, `npm` warned `EBADENGINE`, and the dry run ended with a Windows assertion crash.
  - After upgrading to Node 26.15.0 (npm 11.21.3), the crash was gone.
  - Neither AGENTS.md nor `package.json` pins a Node version.
- **`cf migrate --dry-run`, then `cf migrate`** (pinned to `cf@1.1.0`). It:
  - installed `cf` and `@cloudflare/vite-plugin`;
  - wrote `cloudflare.config.ts` with every binding from `wrangler.jsonc`;
  - updated `.gitignore` to add `.cloudflare/`.
- **`cloudflare.config.ts`, finished by hand:**
  - `accountId` set to `b27bd3a5…`, so no command can land on the old account;
  - `compatibilityDate: "2026-12-11"`, the date in UTC (my local date was a day ahead);
  - no static assets;
  - every binding checked against the old `wrangler.jsonc`.
- **Queues as triggers.** Each consumer is one entry in `triggers`:
  - the main queue (batch 5, timeout 5 s, 3 retries, 30 s retry delay, concurrency 2, `deadLetterQueue` set to the DLQ);
  - the DLQ's own consumer (batch 10, 1 retry, concurrency 1).

  I confirmed the shape from `cf`'s own types rather than guessing.
- **The Durable Object:**
  - `exports.durableObject({ storage: "sqlite" })`, with no `USER_STATE` binding;
  - the code reaches it through `exports.UserState` from `cloudflare:workers`.
- **The Workflow:** `exports.workflow(...)`, plus a `SALES_REPORT` binding, kept so the code and tests didn't change.
- **The build:**
  - moved to Cloudflare's Vite plugin in `vite.config.mts`, keeping the `zod/v4` → `zod` alias from step 9;
  - `wrangler` and `wrangler.jsonc` removed;
  - the scripts now run `cf` (`cf dev`, `cf deploy`, and `cf d1 migrations apply <id> --dir migrations`);
  - `vitest.config.ts` uses `config: true`.
- **Types:** `cf workers types` writes `.cloudflare/types/index.d.ts` (git-ignored), and `worker-configuration.d.ts` is gone.

### Type fixes after the move (approved before applying)

The first typecheck under `cf` had 106 errors, in three groups.

- **A: local-only values.** The local-only values in `.dev.vars` (the migration and local Hyperdrive strings) are no longer in `Env`. `test/local-env.d.ts` now declares them, for tests only.
- **B: the Durable Object.**
  - `userState(env, tenant)` became `userState(tenant)`, reaching the object through `exports.UserState.getByName(tenantObjectName(tenant))`.
  - The name still comes only from `tenantObjectName` (`org:<orgId>:user:<userId>`), and the owner is still passed on every call for the guard.
  - The tests reach the object the same way, including one line of the cross-tenant suite (block 8's owner check, line 488).
- **C: `exports.default`.** `exports.default` is typed as optional, so the test helpers call `exports.default!.fetch(...)`, including cross-tenant line 51. This is a type assertion only.

Two more type-only changes were needed:
- **`cloudflare.config.ts` imports the entrypoint** (`import * as entrypoint from "./src/index.ts" with { type: "cf-worker" }`), so `cf` types `exports.UserState`.
- **That made `Env` circular,** because `src/index.ts` used `satisfies ExportedHandler<Env>`. Its default export is now annotated, `const worker: ExportedHandler<Env> = {…}`, and `test/imports.test.ts` calls `worker.queue!(batch, env, ctx)`.

**After the fixes:**
- the typecheck had 0 errors;
- the CI set (`user-state`, `imports`, `reports`) passed 17, with 13 skipped;
- a grep of `src/` found no `USER_STATE`, and `tenantObjectName` is still the only place that builds a Durable Object name.

## Resources on account `b27bd3a5…`

`cf auth login` was approved in the browser. `cf auth whoami` showed one account only, `b27bd3a5…`. Every resource was made with `cf`, run as `node node_modules/cf/bin/cf`, because `npx.cmd` breaks quoted arguments that contain spaces.

| Resource | Name | ID |
| --- | --- | --- |
| D1 | `learn-mcp-step-14-auth` | `27b978aa-988a-4546-afae-1df06bb34bac` |
| KV | `learn-mcp-step-14-settings` | `078f5f2851b24ff485acdf263b7b651f` |
| Queue | `learn-mcp-step-14-order-imports-dlq` | `3614dc1785df4dd0a1e317d61073a217` |
| Queue | `learn-mcp-step-14-order-imports` | `ab1482f8851d4372925fe915120675dc` |
| Hyperdrive | `learn-mcp-step-14` | `1f1bf173161544b59c6172e8b04c714c` |
| Hyperdrive | `learn-mcp-step-14-enterprise` | `2e0ab56f971140b1b29406a871d0dbfc` |

- **The auth migration** `0001_better_auth.sql` was applied with `--local` first, then to the remote database. `cf` asked "continue?" and used its non-interactive default, yes. A read-only `cf d1 query` showed Better Auth's tables.
- **The account now has:**
  - 4 of 10 D1 databases;
  - 8 of 10 Hyperdrive configs, so step 16 will need an old step's configs deleted first.

### Hyperdrive without a password in a file or a chat

`cf hyperdrive create` takes plain flags (`--origin-host`, `--origin-user`, `--origin-password` and the rest), so no JSON had to pass through Windows PowerShell 5.1. PowerShell 5.1 strips quotes inside arguments to native programs.

- **I ran each create in my own terminal.** The command read the connector password from `.dev.vars.step-14` into a variable, so it was never typed, shown or written to a file.
- **The passwords are safe as plain arguments:** they are base64url only (43 characters, no quotes or spaces).
- **`create` has no caching flag,** so Claude then ran `cf hyperdrive edit <id> --caching-disabled` on each config.
- **`cf hyperdrive get` confirmed:**
  - `learn-mcp-step-14` points at `ep-twilight-rice` and `learn-mcp-step-14-enterprise` at `ep-withered-poetry`;
  - the user is `stockroom_app`, the database is `neondb` and the port is 5432;
  - caching is off, and no password is returned.
- **No JSON files were made,** so there was nothing holding a password to delete.

## Neon

- **The shared tier** is in the learn-mcp-2 project, and **the enterprise tier** is in learn-mcp-enterprise.
- **I deleted `step-13-dev`** in learn-mcp-enterprise first.
- **Then, in both projects:** `step-14` from `step-13`, and `step-14-dev` from `step-14`, with auto-delete set to Never.

| Project | Branch | Endpoint | File |
| --- | --- | --- | --- |
| learn-mcp-2 | `step-14` (graded) | `ep-twilight-rice-bi0sfflj` | `.dev.vars.step-14` |
| learn-mcp-2 | `step-14-dev` | `ep-shy-math-bii9uot8` | `.dev.vars` |
| learn-mcp-enterprise | `step-14` (graded) | `ep-withered-poetry-biob7e4n` | `.dev.vars.step-14` |
| learn-mcp-enterprise | `step-14-dev` | `ep-steep-unit-bion1n0e` | `.dev.vars` |

**Read-only checks**, with no strings shown:
- every owner string is direct (no `-pooler`), uses `neondb_owner` and matches the table;
- every branch has migrations 0001–0015 ("Nothing to apply");
- `stockroom_app` already existed on each branch.

**The branches came with step 13's data:**
- the shared branches have 282 orders in 2 companies;
- the enterprise branches have 1,138 orders in 8 companies.

Step 14's new sign-in database gives the companies new IDs, so those rows belong to nobody here.

**Connector passwords:** `stockroom_app` has a new random password on all four branches (`db:connector`, `db:connector:enterprise`, `db:connector:step-14` and `db:connector:enterprise:step-14`). Each connector string went straight into its git-ignored env file. Step 13's branches and its deployed Hyperdrive configs are separate, so they were untouched.
