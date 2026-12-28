// The Worker's database role can't skip row-level security or do more than the
// tools need (book lesson 19.8). Live, against the test database, as the connector.
//
// Why read the catalog instead of trying a DROP or TRUNCATE: the question is
// "what MAY this role do", and Postgres answers it exactly (pg_roles and
// has_*_privilege) without running anything harmful. The test fails the build
// the day a grant, a console-made role or a role attribute widens the access.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { inTenantTransaction } from "../src/db";

const url = env.HYPERDRIVE?.connectionString;
const live = /^postgres(ql)?:\/\//.test(url ?? "") && !!env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
const asConnector = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  inTenantTransaction(url, "role-check", "read", (q) => q<T>(sql, params));

// Every table in the two schemas, so a table added later is checked too.
const ALL_TABLES = `select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname in ('public', 'staging')`;

describe.skipIf(!live)("the connector role, stockroom_app (live)", { retry: LIVE_RETRY }, () => {
  it("can't skip row-level security: no BYPASSRLS, not a superuser, not in neon_superuser", async () => {
    const [role] = await asConnector(`
      select current_user as name, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb, rolreplication,
             pg_has_role(current_user, 'neon_superuser', 'member') as in_neon_superuser
      from pg_roles where rolname = current_user`);
    expect(role).toEqual({
      name: "stockroom_app",
      rolbypassrls: false,
      rolsuper: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolreplication: false,
      in_neon_superuser: false,
    });
  });

  it("reads only the business tables, the old spreadsheet, its tenants-catalog row, settings and policies; deletes only policy passages", async () => {
    const rows = await asConnector<{ t: string; s: boolean; i: boolean; u: boolean; d: boolean }>(`
      select t,
             has_table_privilege(current_user, t, 'SELECT') as s,
             has_table_privilege(current_user, t, 'INSERT') as i,
             has_table_privilege(current_user, t, 'UPDATE') as u,
             has_table_privilege(current_user, t, 'DELETE') as d
      from (${ALL_TABLES}) tables order by t`);
    const can = (right: "s" | "i" | "u" | "d") => rows.filter((r) => r[right]).map((r) => r.t);
    expect(can("s")).toEqual([
      "public.audit_log", "public.categories", "public.company_plans", "public.company_playbooks", "public.company_settings", "public.customers", "public.event_outbox", "public.import_rows", "public.imports", "public.order_items", "public.orders", "public.plans", "public.policy_documents", "public.policy_passages", "public.products", "public.sales_reports", "public.tenants", "staging.flat_sales",
    ]);
    // tenants (migration 0009) is read-only: the catalog is changed by the operator, never by a tool call.
    // company_settings (migration 0010) and company_playbooks (migration 0013, step 10): a company's
    // own row may be added and changed, never deleted.
    // policy_documents and policy_passages (migration 0011): add_policy_document replaces a
    // document's passages, so passages may be deleted (still only the caller's company, by RLS).
    // imports and import_rows (migration 0014, step 12): the import tool and the queue consumer
    // add and update them; an import's results are never deleted.
    // sales_reports (migration 0015, step 13): start_sales_report adds one, the Workflow and
    // approve_report update it; a report is never deleted.
    // event_outbox (migration 0017, step 15): create_order adds events; only published_at
    // may be updated (a column grant, so it isn't in the table-wide UPDATE list below).
    expect(can("i")).toEqual(["public.company_playbooks", "public.company_settings", "public.event_outbox", "public.import_rows", "public.imports", "public.order_items", "public.orders", "public.policy_documents", "public.policy_passages", "public.sales_reports"]);
    expect(can("u")).toEqual(["public.company_playbooks", "public.company_settings", "public.import_rows", "public.imports", "public.policy_documents", "public.sales_reports"]);
    expect(can("d")).toEqual(["public.policy_passages"]);
  });

  it("an event can't be changed once written: on event_outbox only published_at may be updated", async () => {
    const cols = await asConnector<{ column_name: string }>(`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'event_outbox'
        and has_column_privilege(current_user, 'public.event_outbox', column_name, 'UPDATE')
      order by column_name`);
    expect(cols.map((c) => c.column_name)).toEqual(["published_at"]);
    // And Postgres really refuses it: the privilege check happens before any
    // row is looked at, so "where false" changes nothing even if it got through.
    for (const column of ["data", "name", "org_id", "event_id", "occurred_at"]) {
      // A write transaction, so Postgres checks the grant rather than refusing a read-only one.
      const attempt = inTenantTransaction(url, "role-check", "write", (q) => q(`update public.event_outbox set ${column} = ${column} where false`));
      await expect(attempt, column).rejects.toThrow(/permission denied/);
    }
  }, 60_000); // six separate connections (a catalog query and five refused updates)

  it("can't change the schema: no CREATE in either schema", async () => {
    const [rights] = await asConnector(`
      select has_schema_privilege(current_user, 'public', 'CREATE') as public_create,
             has_schema_privilege(current_user, 'staging', 'CREATE') as staging_create`);
    expect(rights).toEqual({ public_create: false, staging_create: false });
  });

  it("neither the connector nor the owner may TRUNCATE any table (TRUNCATE skips row-level security)", async () => {
    const rows = await asConnector<{ t: string; role: string }>(`
      select t, r.role from (${ALL_TABLES}) tables
      cross join (values ('stockroom_app'), ('neondb_owner')) as r(role)
      where has_table_privilege(r.role, t, 'TRUNCATE')`);
    expect(rows).toEqual([]);
  });

  // ---- Row-level security and the gaps around it (book lessons 19.8 and 19.10) ----
  // Every table with an org_id column, found from the catalog, so a company
  // table added later is checked without anyone editing this test.
  const COMPANY_TABLES = `
    select format('%I.%I', n.nspname, c.relname) as t, c.oid, c.relrowsecurity, c.relforcerowsecurity
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped
    where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema')`;
  const RULE = "(org_id = current_setting('app.tenant_id'::text, true))";

  it("every table holding company rows has row-level security ENABLED and FORCED", async () => {
    const rows = await asConnector<{ t: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(`${COMPANY_TABLES} order by 1`);
    // 10 from step 06, plus the tenants catalog (0009), company settings (0010), the two policy tables (0011)
    // company playbooks (0013, step 10), imports and import_rows (0014, step 12), sales_reports (0015, step 13)
    // and event_outbox (0017, step 15).
    // ...and audit_log (0019, step 16).
    // ...and company_plans, checkout_sessions and stripe_events (0020, step 20).
    expect(rows.length).toBe(23);
    expect(rows.filter((r) => !r.relrowsecurity || !r.relforcerowsecurity).map((r) => r.t)).toEqual([]);
  });

  it("each has exactly one policy, for all roles and commands, with USING and WITH CHECK on the company", async () => {
    const rows = await asConnector<{ t: string; policies: Array<{ name: string; permissive: string; roles: string; cmd: string; qual: string; with_check: string }> }>(`
      select ct.t, coalesce(json_agg(json_build_object(
               'name', p.policyname, 'permissive', p.permissive, 'roles', p.roles::text,
               'cmd', p.cmd, 'qual', p.qual, 'with_check', p.with_check)) filter (where p.policyname is not null), '[]') as policies
      from (${COMPANY_TABLES}) ct
      left join pg_policies p on format('%I.%I', p.schemaname, p.tablename) = ct.t
      group by ct.t order by ct.t`);
    for (const { t, policies } of rows) {
      // A second permissive policy would be OR-ed in and could widen access; a
      // WITH CHECK of true would let a company write rows for another.
      // audit_log (0019) also has one RESTRICTIVE policy: it is AND-ed with
      // tenant_isolation, so it can only narrow access (delete only old rows).
      const restrictive = t === "public.audit_log"
        ? [{ name: "delete_only_old", permissive: "RESTRICTIVE", roles: "{public}", cmd: "DELETE", qual: "(at < (now() - '90 days'::interval))", with_check: null }]
        : [];
      // checkout_sessions (0020) has a second permissive policy, for one role only: the
      // owner of the webhook's lookup function, which stockroom_app can't switch to
      // (billing-live.test.ts tests 13 and 14).
      const lookup = t === "public.checkout_sessions"
        ? [{ name: "webhook_lookup", permissive: "PERMISSIVE", roles: "{stockroom_checkout_lookup}", cmd: "SELECT", qual: "true", with_check: null }]
        : [];
      expect([...policies].sort((a, b) => a.name.localeCompare(b.name)), t).toEqual([
        ...restrictive,
        { name: "tenant_isolation", permissive: "PERMISSIVE", roles: "{public}", cmd: "ALL", qual: RULE, with_check: RULE },
        ...lookup,
      ]);
    }
  });

  it("the connector can't reach a SECURITY DEFINER function (it would run with its owner's rights)", async () => {
    const rows = await asConnector(`
      select n.nspname || '.' || p.proname as f
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema')
        and has_function_privilege(p.oid, 'EXECUTE')`);
    expect(rows).toEqual([]);
  });

  it("the connector can't read a view that isn't security_invoker, or any materialized view", async () => {
    // A plain view runs with its OWNER's rights, so it would read through the
    // owner's BYPASSRLS; a materialized view is a stored copy with no policies.
    const rows = await asConnector(`
      select n.nspname || '.' || c.relname as v, c.relkind
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname not in ('pg_catalog', 'information_schema')
        and has_table_privilege(c.oid, 'SELECT')
        and (c.relkind = 'm'
             or (c.relkind = 'v' and not coalesce('security_invoker=true' = any(c.reloptions)
                                                  or 'security_invoker=on' = any(c.reloptions), false)))`);
    expect(rows).toEqual([]);
  });
});
