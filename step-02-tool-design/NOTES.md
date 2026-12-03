# Step 02 notes

**Live MCP URL:** https://learn-mcp-step-02.khubaibxheikh296.workers.dev/mcp

Deployed on 2026-12-04 as the Worker `learn-mcp-step-02`, bound to the KV namespace `learn-mcp-step-02-notes`. A smoke test on the live server passed: `tools/list` shows the four notes tools, and a test note was created, read, listed and deleted, after which `get_note` said it was not found. Real KV rejects a made-up `list_notes` cursor (the local simulator doesn't), and the model gets the "start again without a cursor" message. Opening the URL in a browser shows "Method not allowed" (HTTP 405), which is expected: MCP clients send `POST` requests.

## Testing in Claude and ChatGPT

I connected the live URL in both clients and tried five prompts in one chat: two saves (Karachi Foods, Lahore Traders), "what notes do we have", "show me the full Karachi Foods note" and "delete the Lahore Traders note".

- **ChatGPT** picked the right notes tool for each prompt. `chatgpt-2.png` shows both notes being saved, and `chatgpt-3.png` shows `get_note` returning the full Karachi Foods note (kind `call`), then the Lahore Traders note being deleted.
- **Claude first answered from its own memory instead of the connector.** It "remembered" the notes inside the chat without calling any tool. It only used the notes tools once the connector was turned on for that chat and I named it in the prompt. Lesson: a well-designed tool still has to be enabled and, at first, asked for by name. Check the tool-use panel to confirm a real tool call happened before trusting the answer.
- **ChatGPT asked for confirmation before deleting.** For "Delete the Lahore Traders note", it asked me to confirm before calling `delete_note`, as `destructiveHint: true` intends. `chatgpt-3.png` was taken after I confirmed, so it shows only the result.
- **The `create_note` description stopped a duplicate save.** Its description says "Each call creates a separate note, so calling it twice saves two copies." When a prompt repeated a note that was already saved, the model did not call `create_note` a second time. This is the description acting as a prompt, which is the point of this step.

Screenshots in this folder:

| File | What it shows |
|---|---|
| `claude.png` | Claude calling `create_note` ("Created step 002 account note") for Karachi Foods and quoting the real note ID. When the same prompt is sent again, Claude refuses to save a duplicate and cites the description: each save makes a new note. It also noticed that `createdAt` is in UTC, 5 hours behind Karachi |
| `chatgpt.png` | ChatGPT answering "What notes do we have so far?" with both notes and their kinds (Karachi Foods: call, Lahore Traders: follow_up), read from `list_notes` |
| `chatgpt-2.png` | ChatGPT saving the Karachi Foods and Lahore Traders notes with `create_note` |
| `chatgpt-3.png` | ChatGPT reading the full Karachi Foods note with `get_note`, then deleting the Lahore Traders note with `delete_note` |

## The notes toolset

Stockroom's sales reps keep account notes, for example "called Ali at Karachi Foods, wants a price list on Friday". The step 1 demo tools are replaced by four notes tools:

| Tool | What it does | Input |
|---|---|---|
| `list_notes` | Lists notes newest first: ID, account, kind, date and an 80-character preview | `limit` (1 to 50, default 10), optional `cursor` for the next page |
| `get_note` | Returns one note in full | `id` |
| `create_note` | Saves a note and returns its new ID | `account` (1 to 100 characters), `body` (1 to 2,000), `kind` (`call`, `meeting`, `email`, `follow_up` or `other`, default `other`) |
| `delete_note` | Deletes one note permanently | `id` |

**Structured output and annotations.** Every tool declares an `outputSchema` and returns matching `structuredContent` (`{ notes, nextCursor? }`, `{ note }` or `{ deletedId }`), plus a short text that still includes note IDs, because some clients show the model only the text. Errors return text only. The annotations tell hosts when to ask the user first:

| Tool | readOnly | destructive | idempotent | openWorld |
|---|---|---|---|---|
| `list_notes`, `get_note` | true | false | true | false |
| `create_note` | false | false | false (two calls save two notes) | false |
| `delete_note` | false | **true** | true (deleting twice leaves the same end state) | false |

These are hints, not security: a server could lie about them. Real protection comes from sign-in (step 4) and server-side confirmations (step 16).

**Errors.** No tool throws at the model. Every problem comes back as `isError: true` with one clear next step, and says what did *not* happen:

| Problem | What the model is told |
|---|---|
| Missing or invalid field | Which field, and what to do, for example "The note text is empty. Ask the user what the note should say." |
| Unknown field (inputs are strict) | "Unknown field(s): due_date. create_note takes only: account, body, kind. Put extra details, such as a due date, in body." Without this, the date would be silently dropped |
| Note not found | "No note with ID … Call list_notes …", plus "Nothing was deleted." for a delete |
| Bad or expired cursor | Start again without a cursor |
| KV failure (an outage, or the free plan's 1,000 writes a day) | "Notes storage is not available right now", what did not happen (for example "The note was not saved, so it is safe to try again"), and to retry in a minute. The real error goes to the Worker logs, never to the model |

**Bad vs good.** [bad-vs-good.md](bad-vs-good.md) compares a deliberately bad version of `create_note` (`save`, in `src/bad-tool.ts`) with the real one, using the schemas the model actually receives. `save` is never registered on the live server; `test/bad-tool.test.ts` runs it on a throwaway server to prove each claim.

- **Code:** `src/notes.ts` holds every Workers KV detail and `src/server.ts` holds the tool definitions, so step 4 can make notes per-user by changing storage in one place.
- **Storage:** each note is stored in KV under `note:<id>`. A short summary goes in the key's metadata, so `list_notes` makes one KV call instead of one per note.
- **Note IDs** (for example `n_lz8k2m9q4_a7f3c1d2`) start with a reverse timestamp. KV lists keys alphabetically, so the newest notes come first.
- **Why KV, not memory:** Cloudflare runs many copies of the Worker and can stop any of them at any time. A note kept in one copy's memory is invisible to the others and lost when that copy stops. Every copy can read KV. KV is eventually consistent, so a new note can take up to a minute to show in `list_notes` from another region.
- **No sign-in yet:** until step 4, anyone with the `/mcp` URL can read and delete every note. Use made-up notes only.

**The KV namespace.** It was created on 2026-12-04 with the command below, and its `id` is in the `NOTES` entry under `kv_namespaces` in `wrangler.jsonc`. The ID is not a secret.

```powershell
npx.cmd wrangler kv namespace create learn-mcp-step-02-notes --binding NOTES
``` Locally, `npm.cmd run dev` and the tests use a simulated KV, so they never touch the real namespace.

## Security

**Audit finding (2026-12-04).** Right after copying the step 1 code, `npm audit` reported 4 high-severity vulnerabilities. They were one bug counted four times: [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) in `ws` 8.21.0, a WebSocket library. A client can make a server built on `ws` use up its memory by sending it many ping messages. The other three flagged packages (`miniflare`, `wrangler` and `@cloudflare/vitest-plugin`) were listed only because they depend on `ws`.

**Who was affected.** Only the local development and test tools, never the deployed Worker. `ws` came in only through `wrangler` and `@cloudflare/vitest-plugin`, which are `devDependencies`, and `npm audit --omit=dev` found 0 vulnerabilities. The deployed bundle was the same size before and after the fix. The only exposure was the local simulator while `npm run dev` or the tests run, and Wrangler listens only on this computer by default.

**Fix.** I bumped the two pinned dev tools in `package.json` instead of running `npm audit fix --force`, which would have changed versions outside the pinned ranges:

| Package | Before | After |
|---|---|---|
| `wrangler` | 4.169.1 | 4.171.0 |
| `@cloudflare/vitest-plugin` | 1.8.4 | 1.10.3 |

Both now share `miniflare` 5.20261201.0-beta, which uses `ws` 8.23.1. After the bump, `npm audit` found 0 vulnerabilities, and the typecheck, tests and a `wrangler deploy --dry-run` bundle all passed.

**Related test fix.** Each test file starts its own local Workers runtime. With several starting at once, the first test in each file took 8 to 17 seconds and failed with "timed out" even though the code was fine. `vitest.config.ts` now runs the files one at a time (`fileParallelism: false`, about 12 seconds for the whole suite instead of 56) and sets `testTimeout` to 15 seconds.
