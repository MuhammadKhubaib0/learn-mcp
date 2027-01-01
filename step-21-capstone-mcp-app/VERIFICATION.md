# Verification: Stockroom Inventory (step 21), 2 January 2027, commit `23ce5f9`

> **Partial evidence package.** This pass covers source code, the latest green CI run, a local test run with three environment timeouts, public staging pages in a browser, and two oracle cases. The authenticated browser/widget check and the rest of the domain oracle were not run. No app code was changed.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck` (widget and skill build, Worker types, `tsc`, `tsc -p widgets`) and `bash scripts/check-architecture.sh` | Pass | Below |
| 2. Automated tests | Latest push CI run 6 on commit `23ce5f9`, and a local `node scripts/test-with.ts none` run | CI passed both test jobs; local run was partial: 172 passed, 3 timed out on local Neon connections, 81 skipped | [CI run 6](https://github.com/MuhammadKhubaib0/learn-mcp/actions/runs/53192805298), below |
| 3. Browser | OpenCode in-app Chromium on the staging server's `/` and `/sign-in` pages; no sign-in attempted | Partial: both public pages loaded; authenticated Claude/ChatGPT widget flow not run | `verification/browser/sign-in-staging.png` |
| 4. Domain | Two learner oracle cases compared with the app after each answer | Partial: both compared cases matched, but conservatively marked as not independent because of the earlier AI-tutor note; required ranking/top N, date edge, empty result and cross-tenant cases not run | `verification/oracle.md` |

## Level 1: source code

- **`npm run typecheck`**: passed, exit code 0. It built four widgets and the `weekly-reorder-review` skill, generated Worker types with `cf workers types --mode development`, then ran `tsc` and `tsc -p widgets` with no errors.
- **`bash scripts/check-architecture.sh`**: passed, exit code 0. All architecture rules passed across 30 files in `src/` and 19 files in `widgets/`.
- **No app code changed in this pass.** The worktree changes are documentation and screenshots.

## Level 2: automated tests

### Latest CI run checked first

The latest push run for commit `23ce5f9` is [step-21 CI/CD run 6](https://github.com/MuhammadKhubaib0/learn-mcp/actions/runs/53192805298), completed **success** on 1 January 2027 at 20:19 UTC (2 January 2027, Karachi):

- **offline** job: build, generate types and typecheck, architecture check, and offline tests all passed.
- **database** job: `All tests, with the database (cross-tenant included)` passed, and `Fail if any test was skipped` passed.
- **deploy-staging** and **deploy-production** jobs: build, deploy and smoke test all passed.

So the three tests that timed out in this local run are not failing on the tested commit in CI, where a database is reachable.

### Local run

Command run from `step-21-capstone-mcp-app`:

```text
node scripts/test-with.ts none
```

Result:

```text
Test Files  2 failed | 29 passed | 5 skipped (36)
Tests       3 failed | 172 passed | 81 skipped (256)
Duration    513.98s
```

In this local environment, all three failures were 15-second test timeouts while stderr showed Neon connection attempts failing (`neon_connect_failed`, attempts 1 to 3) and `database_error`:

1. `test/isolation.test.ts > list_company_members is admin-only > lets an admin list everyone in their own company`
2. `test/isolation.test.ts > list_company_members is admin-only > never shows another company's people`
3. `test/logs.test.ts > log lines > every tool_call line has exactly the agreed fields, and no line holds a name, an email or an argument`

The local run did not prove those tests or the skipped live-database tests. `npm run test:staging` was not run separately in this pass; the CI database job covered the cross-tenant suite on the tested commit.

## Level 3: the running app in a browser

- **Browser driver:** the OpenCode desktop app's in-app Chromium browser.
- **Scope run:** public staging pages only, without signing in. No password was typed.
- **What was observed:**
  - `GET https://learn-mcp-step-21-staging.khubaib-mcp.workers.dev/` returned HTTP 200 and showed `learn-mcp-step-21: the MCP endpoint is at /mcp`.
  - `GET https://learn-mcp-step-21-staging.khubaib-mcp.workers.dev/sign-in` returned HTTP 200, title `Sign in · Stockroom`, heading `Sign in to Stockroom`, an Email field, a Password field, a `Sign in` button and the `New here? Create an account` link.
  - The only console errors were 404 responses for `/favicon.ico`.
- **Screenshot:** `verification/browser/sign-in-staging.png`.
- **Not run:** the authenticated staging flow in Claude, Claude Desktop or ChatGPT, and the figures or behaviour of the four widgets in a live host. The six PNGs at the step folder root (`claude.png`, `claude-2.png`, `claude-3.png`, `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`) are earlier client screenshots; they were not captured by this verification pass and are not counted as a new browser result.

## Level 4: the business oracle

- **Partial.** Two cases were answered by the learner and compared with the app through MCP; both matched. See [verification/oracle.md](verification/oracle.md).
  - Case 1, rice stock: learner `12 bags`; app `stock: 12`, `unit: "bag"`; MATCH.
  - Case 2, sugar total stock value: learner `PKR 11,250`; app preferred price `PKR 3000` for pack of `20`, stock `75 bag`, dashboard `SUGAR-1` value `11250`; MATCH.
- **Independence note:** the learner's first note said an AI tutor did the case 1 arithmetic, which would make that answer not independent; the learner then corrected the record and states they did all the arithmetic themselves. The learner also asked for the domain level to stay marked **partial** and **not independent** because of the earlier note. Both the correction and the conservative status are recorded in `verification/oracle.md`; the two answers are not counted as independent oracle evidence.
- **Comparisons:** each ran in the local Worker test harness against the staging Neon branch, on a temporary test company seeded with `KARACHI_TRADERS`. The temporary test files were deleted, and no app code was changed.
- **Not run:** the required ranking or top N case, date-edge case, empty-result case, and cross-tenant request. No widget in a signed-in browser host was checked against these two answers. The domain level is therefore **partial**.

## What failed and what I changed

- **Local tests:** three tests timed out in this environment on Neon connection errors. The latest green CI run 6 on the same commit passed both the offline and full database test jobs. No app code was changed.
- **Browser:** the staging pages request `/favicon.ico`, which returned 404. It is a console error only; no app code was changed.
- **Oracle:** only two of the required cases ran, and the learner then stopped the cases. No app code was changed.
- **Typecheck command note:** combined `npm run typecheck` attempts hit the shell tool timeout before a later run completed normally and passed; no code changed between runs.

## What this does not prove

- That the domain oracle is complete or independent by itself. Only two cases ran, and the learner asked for them to be marked not independent because of the earlier AI-tutor note; ranking, date edge, empty result and cross-tenant were not run.
- That the authenticated app or widgets behave correctly in Claude or ChatGPT now; the browser check covered only the public staging pages.
- That the widget shows the same figures as the oracle; only the MCP results were compared.
- That production serves the same figures in this pass; production was not checked by hand (only covered by CI smoke).
- Behaviour with real customer volumes, real company data or many users working at once.
