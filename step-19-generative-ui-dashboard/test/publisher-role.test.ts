// Step 16, prompt 5 (risk R8): the service identity's database role,
// stockroom_publisher (migration 0018), used with SET LOCAL ROLE by the outbox
// safety net and the publish step (src/event-delivery.ts, asPublisher).
// Live, as the connector role, on the test database. Writes nothing that stays.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { inTenantTransaction } from "../src/db";
import { PUBLISHER_ROLE } from "../src/event-delivery";

const url = env.HYPERDRIVE?.connectionString;
const live = /^postgres(ql)?:\/\//.test(url ?? "") && !!env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
const ALL_TABLES = `select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname in ('public', 'staging')`;

/** One write transaction for `orgId`, switched to the publisher role first. */
const asPublisherRole = <T>(orgId: string, work: (q: (sql: string, p?: unknown[]) => Promise<Array<Record<string, unknown>>>) => Promise<T>) =>
  inTenantTransaction(url, orgId, "write", async (q) => {
    await q(`set local role ${PUBLISHER_ROLE}`);
    return work(q);
  });

describe.skipIf(!live)("the publisher role, stockroom_publisher (live)", { retry: LIVE_RETRY }, () => {
  it("1. it can't log in, can't skip row-level security, and stockroom_app may switch to it without inheriting its rights", async () => {
    const [r] = await inTenantTransaction(url, "role-check", "read", (q) => q<Record<string, unknown>>(`
      select rolcanlogin, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb,
             pg_has_role('stockroom_app', '${PUBLISHER_ROLE}', 'SET') as app_can_set,
             pg_has_role('stockroom_app', '${PUBLISHER_ROLE}', 'USAGE') as app_inherits
      from pg_roles where rolname = '${PUBLISHER_ROLE}'`));
    expect(r).toEqual({ rolcanlogin: false, rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false, app_can_set: true, app_inherits: false });
  });

  it("2. on every table it can only read event_outbox and update published_at: no insert, delete or truncate anywhere", async () => {
    const rows = await inTenantTransaction(url, "role-check", "read", (q) => q<{ t: string; s: boolean; i: boolean; u: boolean; d: boolean; tr: boolean }>(`
      select t,
             has_table_privilege('${PUBLISHER_ROLE}', t, 'SELECT') as s,
             has_table_privilege('${PUBLISHER_ROLE}', t, 'INSERT') as i,
             has_table_privilege('${PUBLISHER_ROLE}', t, 'UPDATE') as u,
             has_table_privilege('${PUBLISHER_ROLE}', t, 'DELETE') as d,
             has_table_privilege('${PUBLISHER_ROLE}', t, 'TRUNCATE') as tr
      from (${ALL_TABLES}) x order by t`));
    expect(rows.filter((r) => r.s).map((r) => r.t)).toEqual(["public.event_outbox"]);
    expect(rows.filter((r) => r.i || r.u || r.d || r.tr).map((r) => r.t)).toEqual([]);
    const cols = await inTenantTransaction(url, "role-check", "read", (q) => q<{ c: string }>(`
      select column_name as c from information_schema.columns
      where table_schema = 'public' and table_name = 'event_outbox'
        and has_column_privilege('${PUBLISHER_ROLE}', 'public.event_outbox', column_name, 'UPDATE')`));
    expect(cols.map((c) => c.c)).toEqual(["published_at"]);
  });

  it("3. inside the role, Postgres refuses an order insert, any other table write, and any other column of event_outbox", async () => {
    const attempts: Array<[string, string]> = [
      ["insert an order", "insert into orders (org_id, order_id, customer_id, order_date) values ('org-x', 'SO-9999', 'C001', '2026-01-01')"],
      ["insert a customer", "insert into customers (org_id, customer_id, name, email, city) values ('org-x', 'C9999', 'x', 'x@example.com', 'x')"],
      ["change settings", "update company_settings set currency = 'USD' where false"],
      ["delete a passage", "delete from policy_passages where false"],
      ["read orders", "select count(*) from orders"],
      ["change an event's data", "update event_outbox set data = data where false"],
      ["insert an event", "insert into event_outbox (org_id, event_id, name, dedupe_key, data, created_by, request_id) values ('org-x', gen_random_uuid(), 'order.created', 'k', '{}', 't', gen_random_uuid())"],
    ];
    for (const [what, sql] of attempts) {
      await expect(asPublisherRole("org-x", (q) => q(sql)), what).rejects.toThrow(/permission denied/);
    }
    // What it is for still works.
    await expect(asPublisherRole("org-x", (q) => q("update event_outbox set published_at = now() where false"))).resolves.toBeDefined();
    await expect(asPublisherRole("org-x", (q) => q("select count(*) from event_outbox"))).resolves.toBeDefined();
  });

  it("4. row-level security still applies inside the role: it sees only the company set for the transaction", async () => {
    const [{ n }] = (await asPublisherRole("no-such-company-" + crypto.randomUUID().slice(0, 8), (q) =>
      q("select count(*)::int as n from event_outbox"))) as Array<{ n: number }>;
    expect(n).toBe(0);
    const [{ who }] = (await asPublisherRole("org-x", (q) => q("select current_user as who"))) as Array<{ who: string }>;
    expect(who).toBe(PUBLISHER_ROLE);
  });

  it("5. the switch ends with the transaction: the next one is stockroom_app again", async () => {
    await asPublisherRole("org-x", (q) => q("select 1"));
    const [r] = await inTenantTransaction(url, "org-x", "read", (q) => q<{ who: string }>("select current_user as who"));
    expect(r!.who).toBe("stockroom_app");
  });
});
