// A problem with what the caller sent (a bad cursor, an unknown product, a
// reused idempotency key), found while talking to the database. It is theirs
// to fix, so its message goes to the model as is, with what to do next, and
// the transaction it was found in is rolled back: nothing is saved.
// Anything else that goes wrong is a database problem, logged and reported
// as "couldn't answer just now".
export class InputError extends Error {}

// What a log line may say about a database error (book lesson 19.10: logs
// carry the company, tool, outcome and time, never rows, SQL or connection
// strings).
// - Only the SQLSTATE code and the message. Never pg's `detail` (it can hold a
//   whole failing row: "Failing row contains (...)"), `where`, the query text or
//   its parameters.
// - A value quoted after a colon, as in invalid input syntax for type date:
//   "2026-13-01", is replaced with "…". Names Postgres quotes WITHOUT a colon
//   (relation "orders", constraint "orders_pkey") stay: they help debugging and
//   are not company data.
export function safeErrorForLog(error: unknown): { code?: string; message: string } {
  if (!(error instanceof Error)) return { message: "non-error thrown" };
  const raw = (error as Error & { code?: unknown }).code;
  const code = typeof raw === "string" ? raw : undefined;
  const message = error.message.replace(/:\s*"[^"]*"/g, ': "…"').slice(0, 300);
  return code ? { code, message } : { message };
}
