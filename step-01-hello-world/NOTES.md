# Step 01 notes

**Live MCP URL:** https://learn-mcp-step-01.khubaibxheikh296.workers.dev/mcp

A minimal remote MCP server on Cloudflare Workers with two read-only tools:

- `greet`: takes a required `name` (1 to 100 characters) and returns a friendly greeting.
- `get_time`: takes an optional IANA `timezone` (for example `Asia/Karachi`) and returns the current time there, or in UTC if it's left out. An unknown zone returns a clear error the model can recover from.

Opening the URL in a browser shows "Method not allowed" (HTTP 405). That is expected: MCP clients send `POST` requests.

## Before you start

Run every command from this folder (`step-01-hello-world`). On this machine, use `npm.cmd` and `npx.cmd` instead of `npm` and `npx`, because an empty file at `C:\WINDOWS\system32\npm` hides the real npm in PowerShell. The npm cache lives on `D:\npm-cache`, because drive C: is short on space.

```powershell
npm.cmd install --cache D:\npm-cache
```

## Run it locally

```powershell
npm.cmd run dev
```

This starts the Worker at http://127.0.0.1:8787, with the MCP endpoint at http://127.0.0.1:8787/mcp. To try the tools by hand, start the MCP Inspector in a second PowerShell window:

```powershell
npx.cmd --cache D:\npm-cache @modelcontextprotocol/inspector
```

In the Inspector, set **Transport Type** to **Streamable HTTP**, set the URL to `http://127.0.0.1:8787/mcp`, click **Connect**, open **Tools**, then **List Tools**.

## Test it

```powershell
npm.cmd test
npm.cmd run typecheck
```

`npm.cmd test` runs Vitest inside the Workers runtime:

- `test/greet-concurrency.test.ts` sends 20 `greet` calls at once and checks each caller gets their own name back.
- `test/server-per-request.test.ts` checks a 2026-07-28 client and an older (2025) client both work, in either order. It fails if the `McpServer` is ever created once at module level instead of inside the factory, because a shared server gets locked to the first client's protocol version.

`npm.cmd run typecheck` regenerates the Worker types (`wrangler types`) and runs `tsc`.

The tests run on compatibility date 2026-11-24 (set in `vitest.config.ts`), because the test plugin's runtime doesn't support `wrangler.jsonc`'s 2026-11-30 yet.

## Deploy it

```powershell
npx.cmd wrangler login
npm.cmd run deploy
```

`wrangler login` is needed only once per computer. `npm.cmd run deploy` publishes the Worker `learn-mcp-step-01` to the URL at the top of this file, replacing the previous version. Run the tests first.

## What I learned

- The 2026-07-28 protocol has no `initialize` handshake. Every request carries a `_meta` envelope (protocol version, client info, client capabilities) and an `Mcp-Method` header.
- Create the MCP handler once, but build a fresh `McpServer` for every request.
- `compatibility_date` is checked against the date in UTC, so a date that is already "today" in Pakistan can still be in the future for Wrangler.
