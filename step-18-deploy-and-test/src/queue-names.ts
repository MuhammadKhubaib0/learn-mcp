// Step 18: the queue names of every environment, in one place.
//
// Each environment is its own Worker (cloudflare.config.ts) and names its
// queues after itself: learn-mcp-step-18-events in production,
// learn-mcp-step-18-staging-events in staging, learn-mcp-step-18-dev-events
// locally. The consumer is told only the queue's name (batch.queue), so it
// needs every environment's name to tell the events queue from the imports
// queue, and a dead-letter queue from its main queue. Exact names, not a
// pattern: a queue with any other name is never mistaken for one of ours.

/** The Worker names of the three environments (cloudflare.config.ts STAGES). */
export const WORKERS = ["learn-mcp-step-18", "learn-mcp-step-18-staging", "learn-mcp-step-18-dev"] as const;

/** Every environment's name for one queue, e.g. queueNames("events-dlq"). */
export function queueNames(queue: "order-imports" | "order-imports-dlq" | "events" | "events-dlq"): ReadonlySet<string> {
  return new Set(WORKERS.map((worker) => `${worker}-${queue}`));
}
