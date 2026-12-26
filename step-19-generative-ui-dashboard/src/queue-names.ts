// The queue names, in one place. The queues are named after the Worker
// (cloudflare.config.ts). The consumer is told only the queue's name
// (batch.queue), so it needs these to tell the events queue from the imports
// queue, and a dead-letter queue from its main queue. Exact names, not a
// pattern: a queue with any other name is never mistaken for one of ours.
export const WORKER = "learn-mcp-step-19";

/** One queue's full name, e.g. queueName("events-dlq"). */
export function queueName(queue: "order-imports" | "order-imports-dlq" | "events" | "events-dlq"): string {
  return `${WORKER}-${queue}`;
}
