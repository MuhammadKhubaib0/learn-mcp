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
  inTenantTransaction("role-check", "read", (q) => q<T>(sql, params));

// Every table, so a table added later is checked too.
const ALL_TABLES = `select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname = 'public'`;

const BUSINESS = [
  "company_settings", "product_other_names", "product_suppliers", "products", "purchase_order_lines", "purchase_orders", "stock_movements", "suppliers",
].map((t) => `public.${t}`);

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

  it("may do only what the code uses: no table can be changed freely, and only other names can be deleted", async () => {
    const rows = await asConnector<{ t: string; s: boolean; i: boolean; u: boolean; d: boolean }>(`
      select t,
             has_table_privilege(current_user, t, 'SELECT') as s,
             has_table_privilege(current_user, t, 'INSERT') as i,
             has_table_privilege(current_user, t, 'UPDATE') as u,
             has_table_privilege(current_user, t, 'DELETE') as d
      from (${ALL_TABLES}) tables order by t`);
    const can = (right: "s" | "i" | "u" | "d") => rows.filter((r) => r[right]).map((r) => r.t);
    expect(can("s")).toEqual(["public.audit_log", ...BUSINESS, "public.used_confirmations"].sort());
    expect(can("i")).toEqual([...BUSINESS, "public.used_confirmations"].sort());
    expect(can("u")).toEqual([]); // no whole table: only the columns in the next test
    expect(can("d")).toEqual(["public.product_other_names"]);
  });

  it("may change only these columns: never a movement or an order's lines, and on an order only the decision", async () => {
    const rows = await asConnector<{ t: string; columns: string }>(`
      select c.relname as t, string_agg(a.attname, ' ' order by a.attname) as columns
      from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and has_column_privilege(c.oid, a.attnum, 'UPDATE')
      group by c.relname order by c.relname`);
    expect(Object.fromEntries(rows.map((r) => [r.t, r.columns]))).toEqual({
      company_settings: "currency review_notes time_zone updated_at updated_by",
      product_suppliers: "pack_price pack_size preferred",
      products: "name reorder_level target_level unit",
      purchase_orders: "decided_at decided_by status",
      suppliers: "delivery_days min_order name note",
    });
  });

  it("can't change the schema: no CREATE", async () => {
    const [rights] = await asConnector(`
      select has_schema_privilege(current_user, 'public', 'CREATE') as public_create`);
    expect(rights).toEqual({ public_create: false });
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
    expect(rows.map((r) => r.t).sort()).toEqual(["public.audit_log", ...BUSINESS, "public.used_confirmations"].sort());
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
      // audit_log also has one RESTRICTIVE policy: it is AND-ed with
      // tenant_isolation, so it can only narrow access (delete only old rows).
      const restrictive = t === "public.audit_log"
        ? [{ name: "delete_only_old", permissive: "RESTRICTIVE", roles: "{public}", cmd: "DELETE", qual: "(at < (now() - '90 days'::interval))", with_check: null }]
        : [];
      expect([...policies].sort((a, b) => a.name.localeCompare(b.name)), t).toEqual([
        ...restrictive,
        { name: "tenant_isolation", permissive: "PERMISSIVE", roles: "{public}", cmd: "ALL", qual: RULE, with_check: RULE },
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
