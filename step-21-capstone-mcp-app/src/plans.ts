// A change that a person may have to confirm first.
//
// The same plan function runs twice: once to show the person what will happen,
// and again inside the transaction that saves it, after locking the rows. If the
// two differ, somebody changed something in between, and nothing is saved. So a
// yes is only ever for what was shown.

import type { Query } from "./db";
import { InputError } from "./errors";

export type Plan<T = unknown> = {
  /** new: nothing there yet. same: already as asked. change: ask the person first. */
  kind: "new" | "same" | "change";
  /** One or more sentences the person reads: exactly what will happen. */
  summary: string;
  /** What is stored now, as text. Sealed into the confirmation, and compared again before saving. */
  shown: string;
  data: T;
};

export function mustBeUnchanged(now: Plan, shown: string): void {
  if (now.shown !== shown) {
    throw new InputError("Someone changed this while you were deciding, so nothing was changed. Ask again to see it as it is now.");
  }
}

/** Makes others wait until this transaction ends: one save at a time per company, for one kind of thing. */
export async function oneAtATime(q: Query, orgId: string, what: "names" | "orders"): Promise<void> {
  await q("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${what}:${orgId}`]);
}
