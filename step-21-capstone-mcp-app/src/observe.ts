// Step 17, prompt 5: what the server tells us about itself. One place for the
// error types, the custom spans and the background-work log line, so every
// part of the server reports the same way (OBSERVABILITY.md explains how to
// read them).
//
// The rule for everything here: IDs, the tier, the tool, outcomes, counts and
// durations only. Never arguments, names, emails, CSV text, SQL values,
// secrets or error messages that could carry them.

import * as workers from "cloudflare:workers";
import { DatabaseError, DatabaseUnreachableError } from "./db";
import { InputError } from "./errors";

/**
 * Why a call or a job didn't end "ok", as a short fixed label (never a message):
 * - validation: the arguments failed the tool's input schema (the SDK refused them);
 * - input: our own check of the input failed (a bad cursor, an unknown product);
 * - forbidden: the caller's role or scope doesn't allow it;
 * - rate_limited: the caller's per-user limit was used up;
 * - plan_limit: the company has used its plan's calls for the month (step 20);
 * - confirmation_needed: nothing was done yet, the user has to agree first;
 * - database_unreachable: no connection to Neon after the retries (asleep, network);
 * - timeout: a query ran past the statement timeout;
 * - database_error: any other database failure;
 * - tool_error: the tool returned an error of its own (a fixed sentence for the model);
 * - internal: a bug of ours (something threw that shouldn't have).
 */
export type ErrorType =
  | "validation" | "input" | "forbidden" | "rate_limited" | "plan_limit" | "confirmation_needed"
  | "database_unreachable" | "timeout" | "database_error" | "tool_error" | "internal";

/** The error type of something that was thrown. */
export function errorTypeOf(error: unknown): ErrorType {
  if (error instanceof InputError) return "input";
  if (error instanceof DatabaseUnreachableError) return "database_unreachable";
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "57014") return "timeout"; // Postgres: query_canceled (statement_timeout)
  if (error instanceof DatabaseError) return "database_error";
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return "database_error"; // any other Postgres SQLSTATE
  return "internal";
}

/**
 * A tool result can carry its error type to the tool_call log line without
 * the model ever seeing it: a Symbol key is never serialized into the reply.
 */
export const ERROR_TYPE: unique symbol = Symbol("stockroom.errorType");
export function withErrorType<R extends object>(result: R, type: ErrorType): R {
  return Object.assign(result, { [ERROR_TYPE]: type });
}
export function errorTypeOfResult(result: unknown): ErrorType | undefined {
  return (result as { [ERROR_TYPE]?: ErrorType } | null)?.[ERROR_TYPE];
}

// ---- Custom spans --------------------------------------------------------------

/**
 * The only attributes a span may carry. A fixed list, so a value can't slip in
 * by accident: IDs, the tier, the tool or job kind, the outcome and counts.
 */
export interface SpanAttributes {
  orgId?: string;
  userId?: string;
  requestId?: string;
  tier?: "shared" | "dedicated";
  tool?: string;
  kind?: string;
  mode?: "read" | "write";
  outcome?: string;
  errorType?: ErrorType;
  attempt?: number;
  queries?: number;
  rows?: number;
  messages?: number;
  batch?: number;
}

type Tracing = { enterSpan: <T>(name: string, callback: (span: Span) => T) => T; getActiveSpan?: () => Span | undefined };
// `tracing` is in the Workers runtime from late 2026. Where it isn't (an older
// runtime, or a test pool that doesn't provide it), spans are no-ops: the work
// still runs, just without a span.
const tracing = (workers as unknown as { tracing?: Tracing }).tracing;
export const spansAvailable = typeof tracing?.enterSpan === "function";

const clean = (a: SpanAttributes) => Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined)) as Record<string, string | number>;

/**
 * Runs `work` inside a custom span called `stockroom.<area>.<action>`. A span
 * that throws is marked as an error with its error type only (no message).
 * `after` may add counts once the work is done.
 */
export function span<T>(name: string, attributes: SpanAttributes, work: () => Promise<T>, after?: (value: T) => SpanAttributes): Promise<T> {
  if (!spansAvailable) return work();
  return tracing!.enterSpan(`stockroom.${name}`, async (s) => {
    s.setAttributes(clean(attributes));
    try {
      const value = await work();
      if (after) s.setAttributes(clean(after(value)));
      return value;
    } catch (error) {
      const type = errorTypeOf(error);
      s.setAttributes({ errorType: type });
      s.setStatus({ code: "error", message: type });
      throw error;
    }
  });
}

/** The trace this request belongs to, for the log line (undefined when not traced). */
export function currentTraceId(): string | undefined {
  if (!spansAvailable) return undefined;
  const active = tracing!.getActiveSpan?.();
  return active?.isTraced ? active.spanContext().traceId : undefined;
}

// ---- The background-work log line -------------------------------------------------

/**
 * One line per piece of background work (a queue message, a Workflow run, an
 * event delivery, a sweep), with the same IDs as the tool call that started it:
 * requestId comes from the tenant envelope, so `requestId = X` finds the tool
 * call AND everything it set off (trace context isn't carried across Queues
 * and Workflows by the runtime, so this ID is the link).
 */
export interface JobLine {
  kind: "import_batch" | "import_dead_letter" | "event_message" | "event_dead_letter" | "event_sweep" | "report_run";
  orgId?: string;
  userId?: string;
  requestId?: string;
  outcome: string;
  ms: number;
  errorType?: ErrorType | null;
  attempts?: number;
  [count: string]: string | number | boolean | null | undefined;
}
export function logJob(line: JobLine): void {
  const { kind, orgId, userId, requestId, outcome, ms, errorType = null, ...rest } = line;
  (outcome === "ok" ? console.log : console.error)(JSON.stringify({ event: "job", kind, orgId, userId, requestId, outcome, ms, errorType, traceId: currentTraceId() ?? null, ...rest }));
}
