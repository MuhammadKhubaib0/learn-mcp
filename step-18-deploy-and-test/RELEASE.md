# Release checklist: Stockroom step 18

| | Staging | Production |
| --- | --- | --- |
| Worker | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| URL | https://learn-mcp-step-18-staging.kmtmf54mvm.workers.dev/mcp | https://learn-mcp-step-18.kmtmf54mvm.workers.dev/mcp |
| Deployed by | CI, on every push that touches `step-18-deploy-and-test/**` | CI, after my approval in the GitHub `production` environment |
| Cloudflare | account `e1139bdd…`, `--profile step16` | the same |

## 1. Versioning

- **Every Worker version carries its commit.** CI deploys with `--tag <short sha>` and `--message "CI <short sha>"`, so `npm run versions:staging` or `versions:production` maps each version to a commit.
- **The server version** (`version` in `package.json` and in `createServer`, now **0.12.0**) goes up only in a release that changes server code:
  - patch: a fix;
  - minor: a new tool or field;
  - major: a tool removed or renamed, or an input changed so old calls break.

  Notes-only commits don't bump it.
- **The bump and its `CHANGELOG.md` entry go in the same commit,** reviewed in GitHub Desktop.

## 2. Changelog

- **`CHANGELOG.md`, newest first.** Each release names:
  - the version and the commit;
  - the production Worker version ID once it's live;
  - what changed for the people using the tools (not file names);
  - any migration, and whether it is additive.
- **Unreleased changes** collect under "Unreleased" until they ship.

## 3. Before a release

- [ ] CI is green on the commit: typecheck, architecture check, retrieval baseline, offline tests, and the database job (cross-tenant on throwaway Postgres, nothing skipped).
- [ ] CI deployed staging, and its smoke test passed 6 of 6.
- [ ] `npm run test:staging` (the cross-tenant suite against staging) passes. It adds its own test companies and deletes only their rows.
- [ ] One check in a client on staging: `whoami` and one call of whatever changed.
- [ ] **Migrations are additive** (expand first, contract in a later release), so the version running now still works on the new schema. That is what keeps a rollback possible.
- [ ] **Write down production's current version ID** (`npm run versions:production`, the top entry at 100%). It's the rollback target.
- [ ] The `CHANGELOG.md` entry is written.

**The verification gate (from the first release after `a32cdf92`).** All of it on staging, on the build being released, **before** I click Approve:
- [ ] **Only the staging connector is on** in claude.ai and ChatGPT. Then `whoami` in both shows the right account. (On 25 December a question reached production because that connector was still on.)
- [ ] `npm run verify:oracle`: 6 of 6 match, and the deliberate wrong answer is caught.
- [ ] **The browser check:** the five oracle questions in claude.ai as A, question 5 in ChatGPT as B, plus whatever changed. The staging logs confirm each call.
- [ ] **The eval cases** for every tool whose description changed, by hand in both clients. If the server instructions or several tools changed, all 30.
- [ ] `VERIFICATION.md` names the tested commit and staging version, what failed, and what it doesn't prove.
- [ ] `REVIEW.md` has a review of this release: nothing blocking is open, and every important finding is fixed or accepted by me with a reason in `NOTES.md`.
- [ ] **This evidence is committed before the release.** That push starts a newer run. Reject the older run's production job, so the newer run can start, and approve the newer one only if `git diff --stat <tested commit> <evidence commit> -- step-18-deploy-and-test` shows documents and screenshots only.

## 4. Gradual rollout (for a risky change)

A normal release goes to 100% when I approve the CI production job. For a risky one:

1. **Upload without switching traffic:** `cf deploy --prebuilt --mode production` with `--provision=false`, `--tag` and `--message`. Then check that the version exists with `cf workers versions list`. If the CLI can only upload and deploy in one step, deploy to staging first and do the split there.
2. **Split 10% new and 90% old:** `node scripts/rollback.ts --mode production --yes-production --to <new> --percent 10 --with <old>`.
3. **Watch for about 30 minutes** (section 5). Then raise it to 100% with `--to <new>`, or roll back with `--to <old>`.
4. **What a split means for users:** each request can land on either version. The two versions share the database, queues, Durable Objects and Workflow, so both must work on the same schema and message shapes.

## 5. What to watch after each release

For at least 30 minutes, and again the next morning:
- **Workers observability:** the error rate, 5xx responses and exceptions against the last day's normal.
- **`tool_call` log lines:** count by `outcome`. Look for any rise in `error`, `threw`, `refused` or `limited`, and for `invalid_input` on a tool that changed.
- **`insufficient_scope` and `scope_missing` lines.** Enforce mode is on, so a new tool missing from the scope map shows up here.
- **Queues:** backlog and dead-letter counts for the imports and events queues. Anything in a DLQ needs a look.
- **Workflow:** sales-report instances that errored, or that are stuck in "running".
- **One trace of a real tool call** (Observability, Traces): the `stockroom.tool`, `db.transaction` and `ai.embed` spans look normal.
- **CPU time per request** (step 17's known item, about 52 ms on average). A big jump means something heavier is running.
- **Smoke tests:** `node scripts/smoke.ts --base <environment URL>` passes 6 of 6. CI runs it after each deploy.

## 6. Rollback

**When:** a release raises errors, breaks a tool in a client, or puts any tenant's data at risk. Roll back first and investigate afterwards. A tenant-isolation problem is always a rollback.

**How:** a rollback is a new **deployment** of a version that already exists. Nothing is built or uploaded, and the queue consumers and the Workflow stay attached (they belong to the script).

```text
1. npm run versions:production        (or versions:staging)
   Write down the version at 100% now (the bad one) and the last good one.
2. node scripts/rollback.ts --mode production --yes-production --to <last-good-uuid> --dry-run
3. node scripts/rollback.ts --mode production --yes-production --to <last-good-uuid>
4. Check: npm run versions:production shows <last-good-uuid> at 100%;
   node scripts/smoke.ts --base https://learn-mcp-step-18.kmtmf54mvm.workers.dev passes 6/6;
   whoami and one list_orders in Claude, as a production test account.
5. Write it in NOTES.md and CHANGELOG.md: the time, both version IDs, and why.
6. Fix forward through the pipeline (a commit, CI, staging, approval).
```

For staging, the same steps with `--mode staging` (no `--yes-production`).

**What can stop a rollback, and why it's safe here:**
- **Durable Object migrations:** Cloudflare refuses to roll back across a Durable Object migration (a class added, renamed or removed). The step 18 versions all export the same two classes (`CompanyEvents`, `UserState`, SQLite). A release that changes classes must say in `CHANGELOG.md` that it can't be rolled back past.
- **Secrets:** Cloudflare refuses to roll back past a secret change. Don't use `--bypass-deployment-checks`. Deploy a fix instead.
- **Schema:** Neon and D1 migrations move only forward, and a rollback doesn't undo them. So roll back only to a version whose code works on the current schema, which section 3's additive rule guarantees.
- **Queues and the Workflow:** messages and waiting report instances are picked up by whichever version is live. Keep message shapes and Workflow steps backward compatible within a release.
- **CI:** the next push touching `step-18-deploy-and-test/**` redeploys staging over a staging rollback. Production only changes after my approval. Don't approve a production deploy while a rollback is being investigated.
- **Windows:** the helper passes the versions as inline JSON and starts `node.exe` directly from an argument array, with no shell, because cmd and PowerShell can strip the double quotes. Use the helper rather than typing the JSON in PowerShell. cf 1.1.0 lists `--versions @file` in its help but refuses it with "Invalid JSON".

## 7. After the release

- [ ] `CHANGELOG.md` has the production version ID.
- [ ] `NOTES.md` has the CI run, what was watched, and anything odd.
- [ ] `whoami` and the changed tool work on production, in both clients, with the connector refreshed.
- [ ] If anything was rolled back: the fix-forward commit is planned.
