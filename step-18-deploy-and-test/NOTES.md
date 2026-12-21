# Step 18 notes: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT

**Live server (production):** not deployed yet.

**Staging:** not deployed yet.

**Defence video:** step 18 is a milestone, so a project defence is required. Link to come.

## Decisions for this step (20 December)

1. **No custom domain.**
   - **The setup:** staging and production are two separate Workers on workers.dev, on the third Cloudflare account (`e1139bdd…`, `cf --profile step16`):
     - production `learn-mcp-step-18` at https://learn-mcp-step-18.kmtmf54mvm.workers.dev
     - staging `learn-mcp-step-18-staging` at https://learn-mcp-step-18-staging.kmtmf54mvm.workers.dev
   - **Why:** a custom domain needs a domain I own, set up as a zone on the same Cloudflare account. That's a cost and a setup this bootcamp step doesn't need to prove environments, CI and rollbacks. The two workers.dev URLs give the same separation.
   - **What still holds:** each environment has its own origin, so its own token audience (`BETTER_AUTH_URL`). A token issued by staging is refused by production, and the other way round. If Stockroom later adds a domain, it's one `domains` entry in `cloudflare.config.ts`, and clients reconnect once, because the audience changes with the URL.
2. **No Anthropic API credits.** The CI eval gate (prompt 4) is still written: it runs `npm run evals` against staging, with the API key as a CI secret, and blocks the release if the pass rate drops. It can't run without a key, so each production release uses a **manual eval pass** in claude.ai and ChatGPT instead, as in step 17 (see [The Quratulain Zero-Cost AI Workflow](../docs/quratulain-zero-cost-ai-workflow.md)).
3. **Step 17's tool-set proposals are built in this step,** after the copy and the environments, each with a test, and with rule changes and code in separate commits:
   - 4: `list_policy_documents`, plus a confirmation for a duplicate title
   - 5: `get_company_playbook`
   - 6: `cancel_invitation`
   - 7: the audit-log cursor in the text
   - 9: `updated_by` shown as an email
   - 10: a notice when a draft's customer changes
   - 11: small fixes
   - 12: architecture rule 11
   - 13: eval case fixes

   **Proposal 8 (time zone) stays a known issue:** order dates are UTC days, not Karachi days (`src/create-order.ts`).

## Setup: step 18 as its own step (20 December)

**Copied from step 17:**
- source and config, and `ARCHITECTURE.md`, `SECURITY.md`, `OBSERVABILITY.md`;
- `evals/cases.json`, `baseline.json`, `retrieval.json`.

**Left out:** step 17's `README.md`, `NOTES.md`, screenshots, eval results, tallies, `node_modules/`, build output and every `.dev.vars*` file except the example. `compatibilityDate` is `2026-12-20`, and the server version is 0.11.0.

**One config, three modes** (`cloudflare.config.ts`, a switch on `--mode`):

| Mode | Worker | D1 (sign-in) | KV (settings) | Hyperdrive | Queues and Workflow | Rate-limit namespaces |
| --- | --- | --- | --- | --- | --- | --- |
| `production` | `learn-mcp-step-18` | `learn-mcp-step-18-auth` (`c4600fc7…`) | `learn-mcp-step-18-settings` (`dc7adf94…`) | `learn-mcp-step-18` (`4f8477f5…`), `-enterprise` (`451905eb…`) | `learn-mcp-step-18-*` | 1801, 1802 |
| `staging` | `learn-mcp-step-18-staging` | `learn-mcp-step-18-staging-auth` (`1a38e83f…`) | `learn-mcp-step-18-staging-settings` (`e990ffd9…`) | `learn-mcp-step-18-staging` (`5ac7e3f1…`), `-staging-enterprise` (`cf6e696e…`) | `learn-mcp-step-18-staging-*` | 1811, 1812 |
| `development` / `test` | `learn-mcp-step-18-dev` | local only | local only | none (`.dev.vars` strings) | local only | 1821, 1822 |

- **Development mode is local only:** its IDs exist nowhere in the account, so an accidental deploy in that mode fails instead of reaching staging or production data.
- **No mode stops with an error** (`unknown mode undefined`): a bare `cf deploy` can't pick an environment. So every `cf` command in this folder passes `--mode`, even `d1 create`, because `cf` reads the config for the account.
- **The deploy scripts** are `npm run deploy:staging` and `npm run deploy:production`. There's no plain `deploy`.
- **The queue consumer** is told only the queue's name, so `src/queue-names.ts` lists every environment's exact names, so it can tell the events queue from the imports queue, and a dead-letter queue from its main queue.

**Created on 20 December** (all with `--profile step16`):
- **D1:** `learn-mcp-step-18-staging-auth` and `learn-mcp-step-18-auth`, with the auth migration applied locally, then to staging, then to production.
- **KV:** `learn-mcp-step-18-staging-settings` and `learn-mcp-step-18-settings`.
- **Queues:** for staging and then production, `-order-imports-dlq`, `-order-imports`, `-events-dlq` and `-events` (each dead-letter queue first).

**Hyperdrive (21 December),** created by me in my own terminal, because each request holds a database password:
- **The four configs:** each connects as `stockroom_app` to its own step 18 branch, with query caching off. I checked each one's host, user and caching with `cf hyperdrive list`.
- **The request files:** each was written by Claude into a git-ignored `hyperdrive-*.json`, with the password copied from the env files and never shown. All four were deleted after use.
- **A PowerShell lesson:**
  - **The problem:** Windows PowerShell 5.1 strips the double quotes when it passes JSON to `npx.cmd`, so `--body (Get-Content f -Raw)` failed with "Invalid JSON in --body".
  - **The fix:** escape them, with `--body ((Get-Content f -Raw) -replace '"','\"')`.
  - **How I knew it would work:** this was first tested with `--dry-run` on a fake request, and the dry run shows the password as `<redacted>`.
- **A dry-run deploy in each mode** (nothing deployed) shows staging and production each bound to their own D1, KV and two Hyperdrive configs.

**Checks on the copy:**
- typecheck clean (`cf workers types --mode development`, `tsc`, `tsc -p widgets`);
- architecture check passed (46 source files in `src/`, 18 in `widgets/`);
- CI's offline test list: 19 files, 92 passed, 52 skipped, the same as step 17.

The live tests wait for the Neon strings.

**Limits:**
- **Hyperdrive:** 4 of 10 configs used by steps 16 and 17. Step 18 adds 4 (shared and enterprise, for staging and production), so 8 of 10. Dev needs none.
- **D1:** 4 databases on the account.
- **Neon branches:** learn-mcp-2 goes from 6 to 9, learn-mcp-enterprise-2 from 5 to 8. Both are under the free plan's 10.

**Neon branches (made by hand, auto-delete Never),** in both learn-mcp-2 and learn-mcp-enterprise-2 (checked read-only: the shared strings hold Company A and the tenants catalog, the enterprise strings Company B; all 19 migrations):
- `step-18-production` from `step-17`
- `step-18-staging` from `step-18-production`
- `step-18-dev` from `step-18-staging`

**Env files (git-ignored), each with its own new secrets:**
- `.dev.vars` is for local development, with the `step-18-dev` strings.
- `.dev.vars.staging` and `.dev.vars.production` hold each environment's `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET` and Neon strings. Staging and production never share a secret.
- **At deploy time,** only the two secret lines go into a temporary secrets file, which is deleted after the deploy. The Worker never receives a connection string.
- **Connector role:** `stockroom_app` has a new random password on each of the six step 18 branches, written by `npm run db:connector*` into the env files and never shown.

## Incident: an owner connection string pasted into a chat (20–21 December)

**What happened:** while setting up the step 18 branches, I pasted a `neondb_owner` connection string for learn-mcp-2 into the Claude chat by mistake. Claude didn't use it, write it to a file or repeat it, and asked me to reset the password.

**What I did:**
- **Reset `neondb_owner`'s password** on every learn-mcp-2 branch that accepted the pasted one: the graded branches for steps 13 to 17, `production` (the project's root branch), and the three step 18 branches (`step-18-production`, `-staging`, `-dev`).
- **Child branches keep their own copy of a role,** so a reset on one branch doesn't reach the branches made from it. Each branch had to be reset on its own.
- **Read-only check afterwards:** each endpoint got a connect and `select 1` with the pasted password, nothing else. All the graded endpoints for steps 13 to 17 and the six step 18 strings now refuse it. The root branch's endpoint isn't in any of my files, so it was reset but not tested.
- **`stockroom_app` wasn't touched on any older branch.**

**Why the live servers were never affected:**
- Every live Hyperdrive config, for steps 11 to 17 on both accounts, connects as `stockroom_app`, not the owner. Their configs were read to check this.
- No Worker holds a connection string: their secrets are only `BETTER_AUTH_SECRET` (and `REQUEST_STATE_SECRET` from step 16).
- No GitHub workflow uses a database secret: the step 17 CI database job runs on a throwaway Postgres container.

**Left over:** the `MIGRATION_DATABASE_URL` lines in `.dev.vars.step-13` … `.dev.vars.step-17` now hold old owner passwords. They're only for my own migrate and seed scripts on those graded branches, and get a new string if I ever need them.

**Lesson:** connection strings go straight from the Neon console into the git-ignored file in my editor, never into a chat. If one slips, reset the role on that branch **and on every branch made from it or its parent**, then check which endpoints still accept the old password.

## Known issue: dates are UTC days, not Karachi days (proposal 8, "later")

`create_order` stamps the order with today's UTC date. Between midnight and 05:00 in Karachi, an order is dated the day before. It's carried over from step 17 and not built in this step.
