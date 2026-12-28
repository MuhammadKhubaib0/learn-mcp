# Architecture: the server's boundaries

When coding agents write most of the code, nobody reads every line. So this server is governed by its **shape** instead: a short list of boundaries, each checked by `scripts/check-architecture.sh` (run it with `npm run check:architecture`) or by a named test. CI runs both on every push once this step has its workflow (README prompt 7).

**How to change a rule:** change this file and the check in one commit, and the code it governs in another. Never both in the same change, so a reviewer always sees a rule change on its own.

**What changed from step 20:** Stockroom Inventory has one business database and no Durable Objects, KV, queues, Workflows or Stripe (`NOTES.md`). So rules 1, 2, 3, 5 and 9 are narrower, and rule 8, about KV, is now part of rule 2. The numbers stay the same, because code comments and tests refer to them.

**What the checks are:** text searches over `src/` and `widgets/` (comment lines and the generated `src/widgets.generated.ts` are skipped, and `widgets/dist` is built output), plus tests where a search can't see enough. Each rule says how it is checked and what that can't catch.

## Rule 1: one door to the database

**The rule:** only `src/db.ts` imports the database driver (`pg`) and sets the tenant (`app.tenant_id`). Tool code reaches the database only through `forTenant`, which takes the company from the verified token. `inTenantTransaction`, which takes a company ID, is called only by `db.ts` itself and by `audit.ts` (the audit writer, which runs after the response).

**What it protects:** every query a tool runs is in a transaction set to the caller's own company, with row-level security on, and no tool can pass a company of its own choosing.

**Checked by:** the script. `pg` imported anywhere but `db.ts`, `app.tenant_id` anywhere but `db.ts`, or `inTenantTransaction(` called in any file not listed above fails.

**Its limit:** the check works per file. `audit.ts` is trusted to be given the company of the verified request; a search can't prove that. The cross-tenant suite covers it.

## Rule 2: business state lives only in Neon, and sign-in state only in D1

**The rule:** the server has no other store: no Durable Objects, Workers KV, queues, Workflows, R2 or Vectorize, in the code or in `cloudflare.config.ts`. The one thing named after a company outside the databases is the per-person rate-limit key. It is built by `tenantKey(...)` (in `tenant.ts`), in the call itself. The only other rate-limit key is the sign-in limit's in `index.ts`, which uses the caller's IP address, because nobody is signed in yet.

**What it protects:** all company data sits behind one kind of guard, row-level security. A second store would need its own. A rate-limit key without the company or person could let one person use up another's limit.

**Checked by:** the script.

**Its limit:** it looks for the known names of these stores and for the key's text in the call. It can't see where `tenantKey`'s arguments came from; the wrapper passes the verified tenant.

## Rule 3: one business database, and only `db.ts` reads its binding

**The rule:** only `db.ts` reads the `HYPERDRIVE` binding. There is one business database, shared by every company, and no binding for a second one.

**What it protects:** no tool can open a connection of its own, outside the company's transaction.

**Checked by:** the script.

**Its limit:** a binding read through another name (`const b = "HYPERDRIVE"; env[b]`) wouldn't match; rule 9 forbids reading `env` by a computed name, which closes that.

## Rule 4: only `tenant.ts` reads who the request is for

**The rule:** only `tenant.ts` reads the request's auth info (`.authInfo`); every handler learns who it acts for from `tenantOf(ctx)`, which throws if the request has no tenant.

**What it protects:** there is one place that turns a verified token into a company, user and role, and it fails closed. (`confirm.ts`'s `bindOf` used to read the auth info itself and would have bound a confirmation to empty IDs; it now calls `tenantOf`.)

**Checked by:** the script: `.authInfo` in any file but `tenant.ts` fails. (`index.ts` *builds* the auth info for the SDK from the verified token, as `{ authInfo: ... }`, which isn't a read.)

**Its limit:** it can't see a handler that ignores the tenant and takes a company from somewhere else; rule 10 and the cross-tenant suite cover that.

## Rule 5: no company data in a Worker's memory

**The rule:** nothing about a request or a company is kept in module-level state between requests. A module-level `let` or `var` is allowed in only one file:
- `confirm.ts`'s `built`: the confirmation codec, built once from `REQUEST_STATE_SECRET`. It is the same for every company and user; who a confirmation belongs to is sealed into each one per request by `bindOf`, never stored in the codec.

No module-level `new Map(...)` or `new WeakMap(...)` anywhere.

**What it protects:** a Worker isolate serves many companies one after another; anything kept in memory could leak from one company's request into another's, or be lost at any moment. State lives in Neon or D1.

**Checked by:** the script.

**Its limit:** a search can't see a module-level `const` object or array that is changed later (`const seen = []; seen.push(...)`), or state hidden inside a class instance kept at module level.

## Rule 6: every tool goes through `withTenant`

**The rule:** every tool is registered in `server.ts`, and its handler is wrapped in `withTenant("<its name>", ...)`. That wrapper gives the call its tenant from the token, the per-user rate limit, the untrusted-text marking, the `tool_call` log line, the custom span and the audit row.

**What it protects:** no tool can skip the rate limit, the logging or the audit trail.

**Checked by:** the script (no `registerTool(` or `registerAppTool(` outside `server.ts`, and as many `withTenant("` as tool registrations in `server.ts`), **and** `tool-contract.test.ts` test 7, which checks that every registered tool's handler carries `withTenant`'s mark (`WRAPPED_TOOL`) with its own name.

**Its limit:** the script only compares counts, so one tool wrapped twice and another not at all would still balance. Test 7 closes that at run time: each tool is checked on its own. The script checks that test 7 exists.

## Rule 7: widgets never turn data into code or markup

**The rule:** widget source never writes HTML from data and never runs code from a string: no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `dangerouslySetInnerHTML`, `eval(` or `new Function(` anywhere in `widgets/` (`widgets/dist` excluded).

**What it protects:** widgets show product names, supplier names, notes and other text from the database, which may hold markup, a script or an injected instruction. React's text rendering escapes it; these don't.

**Checked by:** the script. Separately, tests send a hostile name (`<img src=x onerror=...>`) and check that it stays plain text (`widget-helpers.test.ts`, and the injection test for each screen that shows company text).

**Its limit:** it can't see markup built another way (a `setAttribute("srcdoc", ...)`, an `href` set to `javascript:`), or code in a library the widgets bundle.

## Rule 8: retired

It said that only `settings.ts` touches Workers KV. This product has no KV: settings are read from Neon, because a changed price must count at once. Rule 2 now fails any use of KV.

## Rule 9: who may read a secret

**The rule:** each Worker secret is read in exactly one module: `BETTER_AUTH_SECRET` only in `auth.ts` (through `requireStrongSecret`), `REQUEST_STATE_SECRET` only in `confirm.ts` (through `requireStateSecret`); both refuse a missing, short or example value at start-up. There is no third secret. `env` is never read by a computed name, copied, spread or looped over, with one named exception, allowed only on its exact line: `env[binding]` in `index.ts`, which picks a sign-in rate-limit binding from the fixed `AUTH_LIMITED` table, never from a request value.

**What it protects:** a secret can't be read by code that has no business with it, and can't reach a log or a reply by dumping `env`.

**Checked by:** the script. `secrets.test.ts` separately checks that no secret's value or shape appears in the code, the logs, errors or tool results.

**Its limit:** it checks the names in code, not what a module does with a secret once it has it; `secrets.test.ts` covers that. The allowed line is matched by its text, so rewording it makes the check fail until this file and the script are updated together.

## Rule 10: no tool input names a company or a user

**The rule:** no tool's input schema has a field matching `org`, `company`, `tenant` or `user`, and every input schema is strict, so an unknown field is refused, never quietly dropped.

**What it protects:** the company and user come only from the verified token. A model, or a prompt injected into it, can't ask for another company's data by naming it.

**Checked by:** tests, not a search: the schemas are Zod code, and a text search would miss a field added through a shared or spread shape and trip on comments. `tool-contract.test.ts` test 8 reads the schemas the server registers (offline, in CI); `tenant.test.ts` checks the same through `tools/list` and sends each such field to every tool; cross-tenant block 2 sends them naming another company. The script checks that test 8 exists.

**Its limit:** the field-name pattern catches the names we'd expect (`org_id`, `orgId`, `company_id`, `tenant_id`, `user_id`, ...). A field that carries a company under an unrelated name (`account`, `workspace`) would pass the test; the cross-tenant suite is what proves no such field reaches another company's data.
