// The Worker's Neon connection, checked against your real dev branch.
//
// Why a live test: the read-only guard is Postgres's job, not ours, so the only
// honest proof is asking Postgres. It runs only when .dev.vars holds a real
// DATABASE_URL (the vitest plugin loads .dev.vars); otherwise it is skipped, so
// the suite still passes on a machine without Neon. It changes nothing.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DatabaseError, withReadOnlyDb } from "../src/db";

const url = env.DATABASE_URL;
const live = !!url && /^postgres(ql)?:\/\//.test(url);

describe("withReadOnlyDb without a connection string", () => {
  it("refuses with a clear message and never tries to connect", async () => {
    await expect(withReadOnlyDb(undefined, async () => 1)).rejects.toThrow(DatabaseError);
    await expect(withReadOnlyDb("not-a-url", async () => 1)).rejects.toThrow(/DATABASE_URL is missing/);
  });
});

describe.skipIf(!live)("withReadOnlyDb on the dev branch (live)", () => {
  it("connects and runs a parameterized query", async () => {
    const rows = await withReadOnlyDb(url, (query) => query<{ answer: number }>("select $1::int + 1 as answer", [41]));
    expect(rows).toEqual([{ answer: 42 }]);
  });

  it("can't write, even if a bug sends a write", async () => {
    await expect(withReadOnlyDb(url, (query) => query("create table should_never_exist (id int)")))
      .rejects.toThrow(/read-only transaction/);
  });
});
