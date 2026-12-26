# Step 19 notes: Generative UI, an intent-driven sales dashboard

**Live server:** https://learn-mcp-step-19.kmtmf54mvm.workers.dev/mcp (not deployed yet)

## Prompt 1: the copy from step 18 (27 December)

**One deployed environment,** `learn-mcp-step-19`, as in step 17. Step 18's staging and production modes, CI deploy jobs, eval gate, rollback scripts, oracle check and release documents stay in step 18.

| Resource | Step 19's own |
| --- | --- |
| D1 (sign-in) | `learn-mcp-step-19-auth` (`7cf39acd…`), auth migration applied |
| KV (settings) | `learn-mcp-step-19-settings` (`6ee21c9c…`) |
| Queues | `learn-mcp-step-19-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` |
| Rate-limit namespaces | 1901, 1902 |
| Neon | a `step-19` branch from `step-18-production` in learn-mcp-2 (shared) and learn-mcp-enterprise-2 (dedicated), auto-delete Never |
| Hyperdrive | `learn-mcp-step-19` (`d015dd71…`, `ep-lively-unit`) and `learn-mcp-step-19-enterprise` (`3062b999…`, `ep-rapid-cell`): each connects as `stockroom_app`, caching off |

**Checks on the copy:** typecheck clean; architecture check passed; retrieval question set passed; offline tests 20 files, 94 passed, 52 skipped.

**The skipped tests need a database.** Step 19 has no dev branch (learn-mcp-2 has no room for one), so they run in CI, on a throwaway Postgres (`.github/workflows/step-19-checks.yml`). They are proven only once that run has passed.

**Old rows:** the `step-19` branches carry step 18's companies. Their IDs aren't in step 19's sign-in database, so no step 19 token can reach them. Nothing was deleted.

**Limits after step 19:** Hyperdrive is at 10 of 10, so step 20 needs room made first.

## Reflection

⬜ TO FILL IN
