# Release checklist: Stockroom Inventory

| | Staging | Production |
| --- | --- | --- |
| Worker | `learn-mcp-step-21-staging` | `learn-mcp-step-21` |
| URL | https://learn-mcp-step-21-staging.khubaib-mcp.workers.dev/mcp | https://learn-mcp-step-21.khubaib-mcp.workers.dev/mcp |
| Sign-in data (D1) | `learn-mcp-step-21-staging-auth` | `learn-mcp-step-21-auth` |
| Neon branch | `staging` | `production` |
| GitHub environment | `step-21-staging` | `step-21-production`, which waits for my approval |
| Deployed by | CI, on a push to `main` that changes this folder or its workflow | CI, after staging, once I approve |

Both are on the Cloudflare account `0fdea6bc…` (`--profile step20` on my computer). Tags never start CI.

## 1. The first deploy

CI can't do this one. The server refuses to start without its two secrets, and CI holds neither. So the first deploy of each Worker is made from my computer, with new random secrets in a temporary git-ignored file that is deleted straight after. Later deploys keep the secrets.

## 2. Before I approve production

- [ ] CI is green: typecheck, architecture check, offline tests, and every test on a throwaway database with none skipped.
- [ ] CI deployed staging, and its smoke test passed.
- [ ] `npm run test:staging` passes at home. It runs the cross-company tests on Neon's `staging` branch, adds invented companies there and deletes nothing.
- [ ] One check in Claude on staging: `get_started`, and one use of whatever changed.
- [ ] **Migrations only add things**, so the version that is live now still works on the new tables. They run on staging first (`npm run db:migrate:staging`, `npm run auth:migrate:staging`), then on production just before I approve.
- [ ] `npm run versions:production`: I write down the version that is at 100% now. It is the one to go back to.
- [ ] `CHANGELOG.md` has an entry, and the version in `package.json` and `src/server.ts` went up if the server's code changed.

If I'm not ready, I reject the run. A run that waits for approval holds back the next one.

## 3. After a release

- [ ] CI's production smoke test passed.
- [ ] `get_started` works in Claude and ChatGPT. If a tool's inputs changed, refresh the connector first.
- [ ] For 30 minutes, and again the next morning, look at the Worker's **Observability** page:
  - errors, and `tool_call` lines whose `outcome` is `threw` or `error`;
  - `scope_missing` lines, which mean a new tool is missing from the scope map;
  - one trace of a real tool call;
  - CPU time per request. The free plan allows 10 ms.
- [ ] `CHANGELOG.md` has the production version ID.

## 4. Rollback

**When:** a release raises errors, breaks a tool, or might show one company another's data. Roll back first and look for the cause afterwards.

A rollback sends all traffic to a version that already exists. It builds and uploads nothing.

1. `npm run versions:production`. Write down the bad version and the last good one.
2. Try it without changing anything: `node scripts/rollback.ts --mode production --yes-production --to <good version ID> --dry-run`
3. Do it: the same command without `--dry-run`.
4. Check: `npm run versions:production` shows the good version at 100%, `npm run smoke:production` passes, and `get_started` works in Claude.
5. Write the time, both version IDs and the reason in `CHANGELOG.md`.
6. Fix the cause through CI as usual. Until then, don't approve a production run.

For staging, use `--mode staging` and leave out `--yes-production`.

**What a rollback can't undo:**
- **Database changes.** Migrations only go forward. That is why they may only add things.
- **A changed secret.** Cloudflare may refuse to go back past one. Deploy a fix instead, and don't bypass its check.

## 5. The GitHub and Cloudflare settings

Checked by hand, because no test can see them:
- [ ] `step-21-staging` and `step-21-production` allow the branch `main` only, and each has the secret `CLOUDFLARE_API_TOKEN`.
- [ ] `step-21-production` has me as required reviewer.
- [ ] The token works in the account `0fdea6bc…` only, with these permissions: Workers Scripts Edit, Account Settings Read, Workers Tail Read, D1 Read, Hyperdrive Read.
- [ ] Step 18's environments, `staging` and `production`, are unchanged. They belong to another account.
