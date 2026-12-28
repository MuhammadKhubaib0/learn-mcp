# Architecture: the server's boundaries

When coding agents write most of the code, nobody reads every line. So this server is governed by its **shape** instead: a short list of boundaries, each checked on every push by `scripts/check-architecture.sh` (run it with `npm run check:architecture`) or by a named test. A change that crosses a boundary fails CI.

**How to change a rule:** change this file and the check in one commit, and the code it governs in another. Never both in the same change, so a reviewer always sees a rule change on its own.

**What the checks are:** text searches over `src/` and `widgets/` (comment lines and the generated `src/widgets.generated.ts` are skipped, and `widgets/dist` is built output), plus tests where a search can't see enough. Each rule says how it is checked and what that can't catch.

## Rule 1: one door to the database

**The rule:** only `src/db.ts` imports the database driver (`pg`) and sets the tenant (`app.tenant_id`). Tool code reaches the database only through `forTenant`, which takes the company from the verified token. `inTenantTransaction`, which takes a company ID, is called only by code that has no token: `db.ts` itself, `router.ts` (the tier lookup), `audit.ts` (the audit writer), `event-delivery.ts` (the event publisher and sweep), `imports-consumer.ts` (the import queue consumer), `report-workflow.ts` (the report Workflow) and `billing.ts` (upgrades and Stripe's webhook, step 20). A webhook has no signed-in user, so `db.ts` also has one read with no company set, `companyForCheckoutSession`, which can only turn a Checkout session ID into its company. Only `billing.ts` calls it.

**What it protects:** every query a tool runs is in a transaction set to the caller's own company, with row-level security on, and no tool can pass a company of its own choosing.

**Checked by:** the script. `pg` imported anywhere but `db.ts`, `app.tenant_id` anywhere but `db.ts`, or `inTenantTransaction(` called in any file not listed above fails. So does `companyForCheckoutSession(` called anywhere but `billing.ts`.

**Its limit:** the check works per file. Background code that calls `inTenantTransaction` is trusted to take the company from a verified tenant envelope and re-check the person (`reloadTenant`); a search can't prove that. It is covered by the authority-at-run-time tests in `imports.test.ts`, `reports.test.ts`, `tasks.test.ts` and `events-live.test.ts`. A new file that mixes tool code and background code would also hide a tool-side call from the check, which is why the import consumer and the report Workflow have files of their own.

## Rule 2: Durable Object names come from the verified company

**The rule:** Durable Object names are built only by `tenantObjectName` (in `tenant.ts`): `org:<orgId>:user:<userId>` or `org:<orgId>`. `getByName` is called only in `user-state.ts`, `company-events.ts` and `company-usage.ts`, always with `tenantObjectName(...)` as its argument. Nothing calls `idFromName` or `newUniqueId`.

**What it protects:** a draft, a rate limit, a confirmation nonce, a company's event subscriptions or its count of tool calls can only ever be reached under the caller's own company and user, never under a name from tool input.

**Checked by:** the script.

**Its limit:** it checks that `tenantObjectName(` is on the same line as `getByName(`, not where `tenantObjectName`'s arguments came from. All three callers pass IDs from the verified tenant, and each object also checks its stored owner on every call (`user-state.test.ts`, cross-tenant block 8).

## Rule 3: only the router chooses the database

**The rule:** only `router.ts` reads the Hyperdrive bindings (`HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE`). Every other file gets a connection string from `databaseUrlFor(...)`, and tool code doesn't call even that: it goes through `forTenant`.

**What it protects:** a tool never knows, or chooses, whether a company is on the shared or the dedicated tier, so it can't send one company's query to another company's database.

**Checked by:** the script.

**Its limit:** a binding read through another name (`const b = "HYPERDRIVE"; env[b]`) wouldn't match; rule 9 forbids reading `env` by a computed name, which closes that.

## Rule 4: only `tenant.ts` reads who the request is for

**The rule:** only `tenant.ts` reads the request's auth info (`.authInfo`); every handler learns who it acts for from `tenantOf(ctx)`, which throws if the request has no tenant.

**What it protects:** there is one place that turns a verified token into a company, user, role and tier, and it fails closed. (`confirm.ts`'s `bindOf` used to read the auth info itself and would have bound a confirmation to empty IDs; it now calls `tenantOf`.)

**Checked by:** the script: `.authInfo` in any file but `tenant.ts` fails. (`index.ts` *builds* the auth info for the SDK from the verified token, as `{ authInfo: ... }`, which isn't a read.)

**Its limit:** it can't see a handler that ignores the tenant and takes a company from somewhere else; rule 10 and the cross-tenant suite cover that.

## Rule 5: no company data in a Worker's memory

**The rule:** nothing about a request or a company is kept in module-level state between requests. A module-level `let` or `var` is allowed in only two files:
- `confirm.ts`'s `built`: the confirmation codec, built once from `REQUEST_STATE_SECRET`. It is the same for every company and user; who a confirmation belongs to is sealed into each one per request by `bindOf`, never stored in the codec.
- `events.ts`'s `listed`: the fixed list of event definitions (names, schemas, descriptions), built from constants on first use. It holds no company.

No module-level `new Map(...)` or `new WeakMap(...)` anywhere.

**What it protects:** a Worker isolate serves many companies one after another; anything kept in memory could leak from one company's request into another's, or be lost at any moment. State lives in Neon, KV or a Durable Object.

**Checked by:** the script.

**Its limit:** a search can't see a module-level `const` object or array that is changed later (`const seen = []; seen.push(...)`), or state hidden inside a class instance kept at module level. The one such counter there was (`sweepStats`) was removed: the company's alarm now returns what it did (`CompanyEvents.runAlarm()`).

## Rule 6: every tool goes through `withTenant`

**The rule:** every tool is registered in `server.ts`, and its handler is wrapped in `withTenant("<its name>", ...)`. That wrapper gives the call its tenant from the token, the per-user rate limit, the untrusted-text marking, the `tool_call` log line, the custom span and the audit row.

**What it protects:** no tool can skip the rate limit, the logging or the audit trail.

**Checked by:** the script (no `registerTool(` or `registerAppTool(` outside `server.ts`, and as many `withTenant("` as tool registrations in `server.ts`), **and** `tool-contract.test.ts` test 7, which checks that every registered tool's handler carries `withTenant`'s mark (`WRAPPED_TOOL`) with its own name.

**Its limit:** the script only compares counts, so one tool wrapped twice and another not at all would still balance. Test 7 closes that at run time: each tool is checked on its own. The script checks that test 7 exists.

## Rule 7: widgets never turn data into code or markup

**The rule:** widget source never writes HTML from data and never runs code from a string: no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `dangerouslySetInnerHTML`, `eval(` or `new Function(` anywhere in `widgets/` (`widgets/dist` excluded).

**What it protects:** widgets show customer names, product names and other text from the database or CSV imports, which may hold markup, a script or an injected instruction. React's text rendering escapes it; these don't.

**Checked by:** the script. Separately, `orders-table.test.ts`, `injection.test.ts` and `widget-helpers.test.ts` test 10 check that a hostile name (`<img src=x onerror=...>`) reaches the widget's data unchanged, as plain text, never turned into HTML by the server.

**Its limit:** it can't see markup built another way (a `setAttribute("srcdoc", ...)`, an `href` set to `javascript:`), or code in a library the widgets bundle.

## Rule 8: only `settings.ts` touches Workers KV

**The rule:** only `settings.ts` uses Workers KV (`env.SETTINGS`), and every key it uses is built by `tenantKey(...)`, through `settingsKey(tenant)` (`org:<orgId>:settings`).

**What it protects:** a key built from tool input, or without the company, could read or overwrite another company's cached settings. (The cache read also treats another company's value as a miss and deletes it.)

**Checked by:** the script: `SETTINGS` used outside `settings.ts` fails, and in `settings.ts` each KV call's key must be `settingsKey(...)` or `tenantKey(...)` written in the call, or the variable `key`, and every `key =` in that file must be assigned from `settingsKey(` or `tenantKey(`.

**Its limit:** a search can't follow a value through other variables or functions. A key built in a helper and passed in under another name would fail the check (safe), but a `key` assigned in one function and reused in another wouldn't be told apart.

## Rule 9: who may read a secret

**The rule:** each Worker secret is read in exactly one module: `BETTER_AUTH_SECRET` only in `auth.ts` (through `requireStrongSecret`), `REQUEST_STATE_SECRET` only in `confirm.ts` (through `requireStateSecret`); both refuse a missing, short or example value at start-up. `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` (step 20) are read only in `stripe.ts`, when billing needs them, so a missing one stops upgrades and not the sales tools; a live Stripe key is refused. `env` is never read by a computed name, copied, spread or looped over, with two named exceptions, each allowed only on its exact line:
- `env[binding]` in `index.ts`, which picks a sign-in rate-limit binding from the fixed `AUTH_LIMITED` table, never from a request value.
- `(env as unknown as Record<string, unknown>)[route.database]` in `router.ts`, which reaches a dedicated company's own Hyperdrive binding. **Why it's safe:** the name comes from that company's row in the tenants catalog, never from a request or a tool's input; it must match `^HYPERDRIVE_[A-Z0-9_]{1,40}$` before the lookup (so no secret's name can pass); and the result must be a Hyperdrive binding, or the call stops with an error. **Why we keep it:** step 7 chose a lookup by name so that a new enterprise database needs only a config entry and a catalog row, with no code change and no deploy of new code. A fixed table in code would remove the computed read but bring that back.

**What it protects:** a secret can't be read by code that has no business with it, and can't reach a log or a reply by dumping `env`.

**Checked by:** the script. `secrets.test.ts` separately checks that no secret's value or shape appears in the code, the logs, errors or tool results.

**Its limit:** it checks the names in code, not what a module does with a secret once it has it; `secrets.test.ts` covers that. The two allowed lines are matched by their text, so rewording either one makes the check fail until this file and the script are updated together. The first version of this check missed the `router.ts` line, because a cast in brackets (`(env as ...)[`) didn't match `env[`; the search now matches both shapes.

## Rule 10: no tool input names a company or a user

**The rule:** no tool's input schema has a field matching `org`, `company`, `tenant` or `user`, and every input schema is strict, so an unknown field is refused, never quietly dropped.

**What it protects:** the company and user come only from the verified token. A model, or a prompt injected into it, can't ask for another company's data by naming it.

**Checked by:** tests, not a search: the schemas are Zod code, and a text search would miss a field added through a shared or spread shape and trip on comments. `tool-contract.test.ts` test 8 reads the schemas the server registers (offline, in CI); `tenant.test.ts` checks the same through `tools/list` and sends each such field to every tool; cross-tenant block 2 sends them naming another company. The script checks that test 8 exists.

**Its limit:** the field-name pattern catches the names we'd expect (`org_id`, `orgId`, `company_id`, `tenant_id`, `user_id`, ...). A field that carries a company under an unrelated name (`account`, `workspace`) would pass the test; the cross-tenant suite is what proves no such field reaches another company's data.
