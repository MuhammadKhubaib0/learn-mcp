# Observability: where to look when something breaks

This is the support guide for the deployed `learn-mcp-step-20` server. It says what the server writes, where to find it, and what to check first for the failures we have actually seen.

**The one rule for everything the server writes:** IDs, the tier, the tool or job kind, outcomes, counts and durations only. Never tool arguments, names, emails, CSV text, SQL values, secrets or the text of an error that could quote them. `test/logs.test.ts` checks this on every run.

## What the server writes

### 1. One `tool_call` line per tool call

```json
{"event":"tool_call","tool":"list_orders","orgId":"…","userId":"…","clientId":"…","tier":"shared",
 "requestId":"…","outcome":"ok","errorType":null,"traceId":"…","ms":412}
```

| Field | Meaning |
| --- | --- |
| `orgId`, `userId`, `clientId` | Who called, from the verified token (never from the arguments). |
| `tier` | `shared` or `dedicated`: which kind of database served the company. |
| `requestId` | One ID per request. Background work started by the call carries the same ID (see below). |
| `outcome` | How the call ended (table below). |
| `errorType` | Why it didn't end `ok`, as a fixed label, or `null`. |
| `traceId` | The trace this call belongs to, or `null` where tracing isn't available (local dev and tests). |
| `ms` | How long the call took on the server. |

| `outcome` | Meaning |
| --- | --- |
| `ok` | It worked. |
| `input_required` | The server asked the person to confirm (an elicitation form, or the two-call fallback's first call). Normal. |
| `refused` | The caller's role or scope doesn't allow it. |
| `limited` | The caller's per-user rate limit was used up. The reply says when to retry. |
| `error` | The tool returned an error the model can act on (bad input, nothing found, the database down). |
| `invalid_input` | The arguments failed the tool's input schema, so the SDK refused them before our code ran. |
| `threw` | Our code threw: a bug. The reply says "Something went wrong on our side". |

| `errorType` | Meaning | First thing to check |
| --- | --- | --- |
| `validation` | Arguments failed the input schema. | The tool's description and schema: is the model guessing a field? |
| `input` | Our own check of the input failed (an unknown product, a bad cursor). | Usually fine: the model got a clear message and can fix it. |
| `forbidden` | Role or scope refused. | The caller's role in the company, and the scopes on their consent. |
| `rate_limited` | Per-user limit reached. | Whether one client is looping. |
| `plan_limit` | The company has used its plan's calls for the month (step 20). | Expected. `get_my_plan` shows the count and when it starts again. |
| `confirmation_needed` | Nothing was done yet: the user has to agree first. | Nothing: the answer is the next call. |
| `database_unreachable` | No connection to Neon after three tries. | Neon's status and the branch's compute (asleep?), then the network. |
| `timeout` | A query ran past the statement timeout. | The trace: which query span is slow. |
| `database_error` | Any other database failure. | The `database_error` line just before it (it has the SQLSTATE code). |
| `tool_error` | The tool returned its own error sentence. | The tool's code for that sentence. |
| `internal` | Something threw that shouldn't have. | The `tool_threw` line just before it. |

### 2. One `job` line per piece of background work

```json
{"event":"job","kind":"import_batch","orgId":"…","userId":"…","requestId":"…","outcome":"ok",
 "errorType":null,"traceId":"…","ms":5230,"done":48,"failed":2,"attempts":1}
```

`kind` is one of `import_batch`, `import_dead_letter`, `event_message`, `event_dead_letter`, `event_sweep` or `report_run`. `outcome` is `ok`, `refused` (the person lost the right since), `ignored` (a message that wasn't ours), `failed`, `retry` (it will be tried again), or for a report how the run ended (`ok` = published, `expired`, `cancelled`, `refused`).

**The link between a call and its background work is `requestId`.** The runtime doesn't carry trace context across Queues or Workflows, so the tenant envelope on every message and every Workflow run carries the `requestId` of the tool call that started it. Searching `requestId = X` finds the call **and** everything it set off. A report that waits for approval runs again later, so it can have several `report_run` lines; the last one says how it ended.

### 3. Other lines worth knowing

`neon_connect_failed` (one per failed connection attempt, with `attempt` and `ms`), `database_error` and `tool_threw` (with the error's class and code, never its message's values), `audit_write_failed`, `event_pending_mark_failed`, `auth_rate_limited`, `draft_expired`.

### 4. Traces and custom spans

Traces are on (`observability.traces` in `cloudflare.config.ts`, every invocation sampled). The runtime traces the fetch, queue and scheduled handlers, outgoing fetches, KV and Durable Object calls by itself. The server adds its own spans, all named `stockroom.<area>.<action>`:

| Span | Around | Attributes (IDs and counts only) |
| --- | --- | --- |
| `stockroom.tool` | the whole tool call | `tool`, `orgId`, `userId`, `requestId`, `tier` |
| `stockroom.db.transaction` | one tenant transaction | `orgId`, `userId`, `requestId`, `tier`, `mode` |
| `stockroom.db.connect` | opening the connection | `orgId` |
| `stockroom.db.work` | the queries inside it | `orgId`, `mode`, `queries`, `rows` |
| `stockroom.do.rate_limit` | the per-user limit in the Durable Object | `tool`, `orgId`, `userId`, `kind` |
| `stockroom.queue.send` | sending to a queue | `orgId`, `requestId`, `kind`, `messages` |
| `stockroom.queue.<kind>` | handling one queue message | `orgId`, `requestId`, `kind`, `attempt` |
| `stockroom.workflow.report_run`, `stockroom.workflow.step` | the report run and each step | IDs, `kind` = the step's name |
| `stockroom.outbox.sweep` | the safety-net sweep | `orgId`, `rows`, `messages` |
| `stockroom.ai.embed` | the Workers AI embedding call | `rows` (how many texts) |

A span that fails is marked as an error with its `errorType` only.

**Where spans don't work:** in local dev and in the Vitest pool the server's span helper does nothing and the work runs normally (see `src/observe.ts`). Tracing is in open beta: spans with no I/O may show 0 ms, and trace IDs don't follow requests outside Cloudflare.

## Where to look

### Live, while it happens

```powershell
node node_modules/cf/bin/cf observability tail --profile step20 --worker learn-mcp-step-20
```

Every log line, as JSON, as it happens. Good for "I'm trying it now, what does the server see?"

### After the fact

In the Cloudflare dashboard: **Workers & Pages → learn-mcp-step-20 → Observability**.

- **Events (logs):** filter by a field, for example `requestId = …`, `orgId = …`, `tool = list_orders`, `outcome = error` or `errorType = database_unreachable`. Invocation logs carry `$metadata.traceId`, which opens the trace.
- **Traces:** open one to see the spans on a timeline. **Reading a slow call:** compare `stockroom.db.connect` with `stockroom.db.work`. A long connect and short work means Neon was asleep or far away; a short connect and long work means the queries themselves are slow (look at `queries` and `rows`).
- **Metrics** (the Worker's page): requests, errors, CPU time and wall time over time. A jump in errors there is the cue to filter the events by `outcome`.

`cf observability telemetry query` from the command line returned `400 Bad Request` for every query on step 16; if it does again, use the dashboard or the tail.

**Limits on the free plan:** logs and traces share 0.5 GB of ingestion a day and are kept for 7 days; one log line can be at most 256 KB. This server writes a few hundred bytes per call, far below that. If a busy client ever gets near it, lower `headSamplingRate` for traces first.

## Five failures and the first thing to check

1. **Calls are slow or fail with `database_unreachable`.** Neon's compute was asleep, or the network dropped. Check the `neon_connect_failed` lines (`attempt` 1 to 3, `ms`) and the trace's `stockroom.db.connect` span. If the first call after a quiet spell is slow and the next ones are fast, it was the compute waking up. If every call fails, check Neon's status page and the branch's endpoint in the Neon console.
2. **A client says "not allowed" (`refused` / `forbidden`).** Check the caller's role in the company (`list_company_members`) and the scopes on their consent. Scope enforcement is on: a client whose token lacks a scope gets `insufficient_scope`.
3. **`limited` / `rate_limited`.** One user went over the per-user limit (20 writes a minute, or the read limits). Look for one `userId` with many `tool_call` lines in a minute: usually a client retrying in a loop. `limited` / `plan_limit` is different: the whole company has used its plan's calls for the month. A `usage_error` line means the counter couldn't be reached; those calls are refused, not let through.
4. **An import never finishes, or rows go missing.** Search `kind = import_batch` for the import's `requestId`. `outcome = retry` lines with an `errorType` show a passing problem that will be retried; an `import_dead_letter` line means a batch used up its retries, and its rows are marked failed so the import still finishes. `get_import_status` tells the person which rows failed and why.
5. **A report is stuck.** `get_report_status` says which step it's on. If it's waiting for approval, that's normal (up to 3 days). Otherwise search `kind = report_run` for its `requestId`: `failed` with an `errorType` says which kind of failure, and the Workflow's page in the dashboard (**Workflows → learn-mcp-step-20-sales-report**) shows each step and its retries.
