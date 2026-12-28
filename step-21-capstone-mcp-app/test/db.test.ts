// forTenant, the Worker's only door to Neon, checked against your real dev
// branch through the HYPERDRIVE binding (locally it connects straight to
// the test database as the connector role, stockroom_app).
//
// Why live: the read-only guard and the per-transaction company are Postgres's
// job, not ours, so the only honest proof is asking Postgres. Skipped when
// .dev.vars has no connector string (run `npm run db:connector`). Changes nothing.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DatabaseError, inTenantTransaction } from "../src/db";

const url = env.HYPERDRIVE?.connectionString;
const live = !!url && /^postgres(ql)?:\/\//.test(url) && !!env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;

describe("forTenant without a usable connection or company", () => {
  it("refuses with a clear message and never tries to connect", async () => {
    await expect(inTenantTransaction(undefined, "org-a", "read", async () => 1)).rejects.toThrow(DatabaseError);
    await expect(inTenantTransaction("not-a-url", "org-a", "read", async () => 1)).rejects.toThrow(/no connection string/);
    await expect(inTenantTransaction("postgres://x@localhost/db", "", "read", async () => 1)).rejects.toThrow(/No company/);
  });
});

describe.skipIf(!live)("forTenant on the dev branch (live)", () => {
  it("connects as the connector role, not the owner", async () => {
    const [row] = await inTenantTransaction(url, "org-a", "read", (q) => q<{ me: string }>("select current_user as me"));
    expect(row).toEqual({ me: "stockroom_app" });
  });

  it("sets the company for this transaction, from the parameter", async () => {
    const [row] = await inTenantTransaction(url, "org-a", "read", (q) =>
      q<{ tenant: string; timeout: string }>("select current_setting('app.tenant_id', true) as tenant, current_setting('statement_timeout') as timeout"));
    expect(row).toEqual({ tenant: "org-a", timeout: "5s" });
  });

  it("a read transaction can't write, even if a bug sends a write", async () => {
    // A harmless write: a temporary table, refused before it exists.
    await expect(inTenantTransaction(url, "org-a", "read", (q) => q("create temporary table should_never_exist (id int)")))
      .rejects.toThrow(/read-only transaction/);
  });
});
