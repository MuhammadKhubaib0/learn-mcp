# Observability: where to look when something breaks

This is the support guide for `learn-mcp-step-21` and its staging copy, `learn-mcp-step-21-staging`, once they are deployed. Each has its own logs, so check that you opened the right Worker. It says what the server writes, where to find it, and what to check first for the failures we have actually seen.

**The one rule for everything the server writes:** IDs, the tool, outcomes, counts and durations only. Never tool arguments, names, emails, SQL values, secrets or the text of an error that could quote them. `test/logs.test.ts` checks this on every run.

## What the server writes

### 1. One `tool_call` line per tool call

```json
{"event":"tool_call","tool":"get_started","orgId":"…","userId":"…","clientId":"…",
 "requestId":"…","outcome":"ok","errorType":null,"traceId":"…","ms":412}
```

| Field | Meaning |
| --- | --- |
| `orgId`, `userId`, `clientId` | Who called, from the verified token (never from the arguments). |
| `requestId` | One ID per request. |
| `outcome` | How the call ended (table below). |
| `errorType` | Why it didn't end `ok`, as a fixed label, or `null`. |
| `traceId` | The trace this call belongs to, or `null` where tracing isn't available (local dev and tests). |
| `ms` | How long the call took on the server. |

| `outcome` | Meaning |
| --- | --- |
| `ok` | It worked. |
| `input_required` | The server asked the person to confirm (an elicitation form, or the two-call fallback's first call). Normal. |
| `refused` | The caller's role or scope doesn't allow it. |
| `limited` | The caller's rate limit was used up. The reply says when to retry. |
| `error` | The tool returned an error the model can act on (bad input, nothing found, the database down). |
| `invalid_input` | The arguments failed the tool's input schema, so the SDK refused them before our code ran. |
| `threw` | Our code threw: a bug. The reply says "Something went wrong on our side". |

| `errorType` | Meaning | First thing to check |
| --- | --- | --- |
| `validation` | Arguments failed the input schema. | The tool's description and schema: is the model guessing a field? |
| `input` | Our own check of the input failed (a bad cursor). | Usually fine: the model got a clear message and can fix it. |
| `forbidden` | Role or scope refused. | The caller's role in the company, and the scopes on their consent. |
| `rate_limited` | Per-user limit reached. | Whether one client is looping. |
| `confirmation_needed` | Nothing was done yet: the user has to agree first. | Nothing: the answer is the next call. |
| `database_unreachable` | No connection to Neon after three tries. | Neon's status and the branch's compute (asleep?), then the network. |
| `timeout` | A query ran past the statement timeout. | The trace: which query span is slow. |
| `database_error` | Any other database failure. | The `database_error` line just before it (it has the SQLSTATE code). |
| `tool_error` | The tool returned its own error sentence. | The tool's code for that sentence. |
| `internal` | Something threw that shouldn't have. | The `tool_threw` line just before it. |

### 2. Other lines worth knowing

| Line | When |
| --- | --- |
| `invitation_created`, `invitation_accepted` | A link was made or used: the invitation's ID and role, never the email or the link. |
| `neon_connect_failed` | One failed connection attempt, with `attempt` and `ms`. |
| `neon_client_error` | An open connection to Neon broke. |
| `database_error`, `storage_error`, `tool_threw` | Something failed in Neon, in D1 or in our code: the error's class and code, never its values. |
| `audit_write_failed` | An audit row was lost. |
| `auth_rate_limited` | One network address went over the sign-in limits. |
| `company_read` | A resource or the company's notes skill was read: `what`, the IDs, `outcome`, `errorType`, `traceId` and `ms`. `test/logs.test.ts` checks its fields. |
| `scope_missing`, `mcp_body_too_large` | A call was refused before it reached a tool. |

### 3. Traces and custom spans

Traces are on (`observability.traces` in `cloudflare.config.ts`, every invocation sampled). The runtime traces each request and its D1 calls by itself. The server adds its own spans, all named `stockroom.<area>.<action>`:

| Span | Around | Attributes (IDs and counts only) |
| --- | --- | --- |
| `stockroom.tool` | the whole tool call | `tool`, `orgId`, `userId`, `requestId` |
| `stockroom.db.transaction` | one tenant transaction | `orgId`, `userId`, `requestId`, `mode` |
| `stockroom.db.connect` | opening the connection | `orgId` |
| `stockroom.db.work` | the queries inside it | `orgId`, `mode`, `queries`, `rows` |

A span that fails is marked as an error with its `errorType` only.

**Where spans don't work:** in local dev and in the Vitest pool the server's span helper does nothing and the work runs normally (see `src/observe.ts`). Tracing is in open beta: spans with no I/O may show 0 ms, and trace IDs don't follow requests outside Cloudflare.

## Where to look

### Live, while it happens

```powershell
node node_modules/cf/bin/cf observability tail --profile step20 --worker learn-mcp-step-21
```

Every log line, as JSON, as it happens. Good for "I'm trying it now, what does the server see?"

### After the fact

In the Cloudflare dashboard: **Workers & Pages → learn-mcp-step-21 → Observability**.

- **Events (logs):** filter by a field, for example `requestId = …`, `orgId = …`, `tool = invite_member`, `outcome = error` or `errorType = database_unreachable`. Invocation logs carry `$metadata.traceId`, which opens the trace.
- **Traces:** open one to see the spans on a timeline. **Reading a slow call:** compare `stockroom.db.connect` with `stockroom.db.work`. A long connect and short work means Neon was asleep or far away; a short connect and long work means the queries themselves are slow (look at `queries` and `rows`).
- **Metrics** (the Worker's page): requests, errors, CPU time and wall time over time. A jump in errors there is the cue to filter the events by `outcome`.

`cf observability telemetry query` from the command line returned `400 Bad Request` for every query on step 16; if it does again, use the dashboard or the tail.

**Limits on the free plan:** logs and traces share 0.5 GB of ingestion a day and are kept for 7 days; one log line can be at most 256 KB. This server writes a few hundred bytes per call, far below that. If a busy client ever gets near it, lower `headSamplingRate` for traces first.

## Failures and the first thing to check

1. **Calls are slow or fail with `database_unreachable`.** Neon was asleep, or the network dropped. Look at the `neon_connect_failed` lines and the `stockroom.db.connect` span. If only the first call after a quiet time is slow, Neon was waking up. If every call fails, check Neon's status page and the branch in its console.
2. **A client says "not allowed" (`refused` / `forbidden`).** Check the person's role with `list_company_members`, then the scopes they agreed to when they connected.
3. **`limited` / `rate_limited`.** One person made more than 60 calls in a minute. Look for one `userId` with many `tool_call` lines: usually a client in a loop.
4. **An invitation link doesn't work.** The page gives the same answer for every reason, on purpose. Check whether it is older than 24 hours, was used, was replaced by a newer one, or is for another email. Inviting the person again always fixes it.
