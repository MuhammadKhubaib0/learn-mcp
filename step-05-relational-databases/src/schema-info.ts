// describe_schema: the business tables, their columns and keys, read from
// Postgres's own catalog, plus how many rows the caller's company has in each.
//
// Plan (why it looks like this):
// 1. Read the live catalog, not a hand-written copy, so the answer can't drift
//    from the real schema after a migration.
// 2. Only the tables in TABLES are shown: the five normalized tables and the
//    old flat spreadsheet. schema_migrations and the 1NF/2NF steps stay hidden.
// 3. The table list is a parameter (an array), so the SQL stays fixed text.
// 4. Row counts are per company: each count filters on org_id = $1.

import type { ReadQuery } from "./db";

export const TABLES = [
  "public.categories",
  "public.customers",
  "public.products",
  "public.orders",
  "public.order_items",
  "staging.flat_sales",
] as const;
export type TableName = (typeof TABLES)[number];

export interface TableInfo {
  table: string;
  description: string | null;
  rows_for_your_company: number;
  columns: Array<{ name: string; type: string; nullable: boolean }>;
  primary_key: string[];
  foreign_keys: string[];
  unique: string[];
  checks: string[];
}

// One query for every column of the chosen tables, in table order.
const COLUMNS_SQL = `
  select n.nspname || '.' || c.relname                      as table,
         a.attname                                          as name,
         format_type(a.atttypid, a.atttypmod)               as type,
         not a.attnotnull                                   as nullable,
         obj_description(c.oid, 'pg_class')                 as description
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
  where n.nspname || '.' || c.relname = any($1::text[])
  order by array_position($1::text[], n.nspname || '.' || c.relname), a.attnum`;

// Keys and rules, written as Postgres prints them, e.g.
// FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id).
const CONSTRAINTS_SQL = `
  select n.nspname || '.' || c.relname          as table,
         k.contype                              as kind,
         pg_get_constraintdef(k.oid)            as definition,
         array(select a.attname from unnest(k.conkey) with ordinality u(attnum, pos)
               join pg_attribute a on a.attrelid = c.oid and a.attnum = u.attnum
               order by u.pos)::text[]          as columns
  from pg_constraint k
  join pg_class c     on c.oid = k.conrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname || '.' || c.relname = any($1::text[])
  order by k.conname`;

// Fixed text: one count per table, each for the caller's company only.
const COUNTS_SQL = `
  select 'public.categories' as table,  count(*)::int as rows from categories  where org_id = $1
  union all select 'public.customers',   count(*)::int from customers   where org_id = $1
  union all select 'public.products',    count(*)::int from products    where org_id = $1
  union all select 'public.orders',      count(*)::int from orders      where org_id = $1
  union all select 'public.order_items', count(*)::int from order_items where org_id = $1
  union all select 'staging.flat_sales', count(*)::int from staging.flat_sales where org_id = $1`;

export async function describeSchema(query: ReadQuery, orgId: string, only?: TableName): Promise<TableInfo[]> {
  const tables = only ? [only] : [...TABLES];
  const columns = await query<{ table: string; name: string; type: string; nullable: boolean; description: string | null }>(
    COLUMNS_SQL, [tables],
  );
  const constraints = await query<{ table: string; kind: string; definition: string; columns: string[] }>(
    CONSTRAINTS_SQL, [tables],
  );
  const counts = new Map(
    (await query<{ table: string; rows: number }>(COUNTS_SQL, [orgId])).map((r) => [r.table, r.rows]),
  );

  return tables.map((table) => {
    const cols = columns.filter((c) => c.table === table);
    const rules = constraints.filter((k) => k.table === table);
    return {
      table,
      description: cols[0]?.description ?? null,
      rows_for_your_company: counts.get(table) ?? 0,
      columns: cols.map(({ name, type, nullable }) => ({ name, type, nullable })),
      primary_key: rules.find((k) => k.kind === "p")?.columns ?? [],
      foreign_keys: rules.filter((k) => k.kind === "f").map((k) => k.definition),
      unique: rules.filter((k) => k.kind === "u").map((k) => k.definition),
      checks: rules.filter((k) => k.kind === "c").map((k) => k.definition),
    };
  });
}
