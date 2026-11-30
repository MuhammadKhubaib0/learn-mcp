# Step 00: Readiness check — my notes

Date: 1 December 2026
Fork: `MuhammadKhubaib0/learn-mcp`, cloned with GitHub Desktop to `C:\Users\Admin\Documents\GitHub\learn-mcp` (Windows)

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | v24.12.0 (meets "24 or later") |
| npm | 11.6.2 |
| git | 2.44.0.windows.1 |
| Wrangler (`npx wrangler --version`) | 4.169.1 |

## The seven checks

| Check | Passed? | What I read / notes |
| --- | --- | --- |
| 1. Git and GitHub | Pending | Fork and clone done in GitHub Desktop. Passes once this file is committed (`step-00: readiness check`), tagged `step-00-done` and pushed to my fork. |
| 2. The terminal | Yes | Ran all four version commands. Set `STOCKROOM_ENV=dev` in cmd (`set` / `echo %STOCKROOM_ENV%`), saw `dev`; a new window printed nothing because a variable set with `set` lives only in that window's session, not permanently. |
| 3. Reading TypeScript | Not yet in my own words | My answers matched the README's answer section. Skipped the follow-up questions (empty `sku`, `onHand` lower than `quantity`, missing `await` on `res.json()`). To review before Step 01's tools: book 13.6, 14.4, 14.5, 14.8. |
| 4. HTTP, JSON and APIs | Not yet answered | `curl.exe -i` on the GitHub API ran and returned the full response. Still to answer: status code, content-type, `default_branch`, status for a missing repo, and what `Authorization: Bearer` is for. To read: book 14.7. |
| 5. SQL basics | Deferred | Will review before Step 05. To read: book 19.2, 19.3. |
| 6. Keeping secrets safe | Yes (on second try) | Found `.dev.vars` (and `!.dev.vars.example`) in `.gitignore`. Secret lives in `.dev.vars` locally; `.gitignore` only tells git not to track it. Deployed: `npx wrangler secret put STRIPE_SECRET_KEY` (exact name, no spaces). Leaked key: rotate first — make a new key and revoke the old one, because deleting the commit doesn't help once a public fork may have been copied. |
| 7. Working with Claude in a Claude project | Mostly | Project "hackathon fde" with instructions saying Claude never commits or pushes. Local `learn-mcp` folder added (repo root). Installed Anthropic's `mcp-server-dev` plugin; `build-mcp-server` answered: a remote MCP server over streamable HTTP. Asked Claude which folders, permissions and accounts it can use (details below). |

## Setup notes (check 7)

- **GitHub fork in the project:** the project's folder menu only offered local folders, so the fork isn't added as a repository yet. Only needed for cloud sessions.
- **What Claude can reach in a thread:** only the `learn-mcp` folder (read and write, no delete). No shell in my folder, so it cannot commit or push. No Cloudflare, Neon, Stripe or GitHub accounts connected.
- **To check myself:**
  - Gmail is connected to my Claude account but isn't needed for this bootcamp; consider turning it off (least privilege).
  - Find out whether "Auto" next to the model is the permission mode; if so, switch to a mode that asks before each command.
- **Skill vs bootcamp:** the `build-mcp-server` skill's Cloudflare reference still shows `McpAgent`; this bootcamp uses `createMcpHandler` (AGENTS.md wins).

## Gaps to close

- [ ] Check 3: answer the three follow-up questions in my own words
- [ ] Check 4: answer the five questions from the `curl.exe` output
- [ ] Check 5: predict the SQL result before Step 05
- [ ] Check 1: commit, tag `step-00-done`, push
