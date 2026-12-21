// Copies the demo company's sales into YOUR company, so your signed-in account
// sees data when the tools ask Neon. Runs on your computer with Node:
//   npm run db:seed -- --org <yourOrgId>              -> dev branch    (.dev.vars)
//   npm run db:seed:production -- --org <yourOrgId>      -> graded branch (.dev.vars.production)
//   npm run db:seed:enterprise -- --org <orgId>         -> the enterprise project's dev branch
//   npm run db:seed:enterprise:production -- --org <orgId> -> its production branch
//   add --dry-run to see what it would copy, then undo everything.
//   (--from names the owner string to use; MIGRATION_DATABASE_URL by default.
//    Every tenant database has the demo company, from migration 0001.)
//
// Where the org ID comes from: the deployed auth database, with
//   npx.cmd cf d1 execute learn-mcp-step-18-auth (or learn-mcp-step-18-staging-auth) --profile step16 --command "select o.id, o.name, u.name as person from organization o join member m on m.organizationId = o.id join user u on u.id = m.userId"
// (drop --remote for wrangler dev's local one). They give different org IDs.
//
// Plan (why it looks like this):
// 1. Row-level security (migration 0008) shows a transaction ONE company: the
//    one set with set_config('app.tenant_id', ..., true), exactly as the
//    Worker's forTenant does. So each table is copied in two halves inside the
//    same transaction: set the demo company and read its rows (as JSON, which
//    keeps every value exact), then set YOUR company and insert them. Under a
//    role without BYPASSRLS, a single INSERT ... SELECT across two companies
//    would be refused, by design. (Our owner role, neondb_owner, has BYPASSRLS
//    and would get away with it; the script doesn't rely on that.)
// 2. The ids (C001, P001, SO-0001) stay the same, only org_id changes. That is
//    possible because every key starts with the company: (your-org, C001) and
//    (demo-company, C001) are two different rows.
// 3. Parents before children (categories, customers, products, orders, then
//    order_items), so every foreign key finds its row.
// 4. One transaction: all of it lands, or none of it does.
// 5. ON CONFLICT DO NOTHING: running it twice copies nothing the second time,
//    and never overwrites rows your company already has.
// 6. The org ID is a parameter ($1), never pasted into the SQL text.

import pg from "pg";

const DEMO_ORG = "demo-company";

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const org = args[args.indexOf("--org") + 1];
if (!args.includes("--org") || !org) fail("Say which company to copy into: npm run db:seed -- --org <yourOrgId> (see the comment at the top for how to find it).");
// Better Auth's org IDs are letters and digits; this also keeps out spaces,
// quotes and anything else that isn't an ID.
if (!/^[A-Za-z0-9_-]{8,64}$/.test(org)) fail(`"${org}" doesn't look like an org ID (8 to 64 letters, digits, - or _).`);
if (org === DEMO_ORG) fail("That is the demo company itself; pass YOUR org ID.");

const fromKey = args.includes("--from") ? args[args.indexOf("--from") + 1] ?? "" : "MIGRATION_DATABASE_URL";
if (!/^([A-Z][A-Z0-9]*_)?MIGRATION_DATABASE_URL$/.test(fromKey)) fail(`--from must name an owner string such as ENTERPRISE_MIGRATION_DATABASE_URL, not ${fromKey}.`);
const url = process.env[fromKey];
if (!url || !/^postgres(ql)?:\/\//.test(url)) fail(`${fromKey} is missing. See .dev.vars.example.`);

// Each table: columns to copy (org_id is replaced by the target company).
const TABLES: Array<[table: string, columns: string]> = [
  ["staging.flat_sales", "row_no, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity"],
  ["categories", "category_id, name"],
  ["customers", "customer_id, name, email, city"],
  ["products", "product_id, name, category_id, list_price_cents, description"],
  ["orders", "order_id, customer_id, order_date"],
  ["order_items", "order_id, product_id, quantity, unit_price_cents"],
];

const client = new pg.Client({ connectionString: url });
client.on("error", (error) => fail(`Lost the connection to Neon: ${error.message}`));
await client.connect();
const target = new URL(url);
console.log(`Neon endpoint ${target.hostname.split(".")[0]}, database ${target.pathname.slice(1)}: copying ${DEMO_ORG} -> ${org}${dryRun ? " (dry run)" : ""}`);

try {
  const { rows: [ready] } = await client.query<{ ok: boolean }>("select to_regclass('public.order_items') is not null as ok");
  if (!ready?.ok) fail("The normalized tables don't exist on this branch yet. Run the migrations first (npm run db:migrate).");

  await client.query("begin");
  for (const [table, columns] of TABLES) {
    // Table and column names come from the fixed list above, never from input.
    // Read as the demo company...
    await client.query("select set_config('app.tenant_id', $1, true)", [DEMO_ORG]);
    const { rows: [source] } = await client.query<{ rows: unknown }>(
      `select coalesce(json_agg(t), '[]') as rows from ${table} t where org_id = $1`,
      [DEMO_ORG],
    );
    // ...then write as your company. json_populate_recordset turns the JSON back
    // into rows of the table's own types; org_id is replaced by yours.
    await client.query("select set_config('app.tenant_id', $1, true)", [org]);
    const result = await client.query(
      `insert into ${table} (org_id, ${columns})
       select $1, ${columns} from json_populate_recordset(null::${table}, $2::json)
       on conflict do nothing`,
      [org, JSON.stringify(source?.rows ?? [])],
    );
    console.log(`  ${table.padEnd(20)} ${String(result.rowCount ?? 0).padStart(4)} row(s) copied`);
  }
  await client.query(dryRun ? "rollback" : "commit");
  console.log(dryRun ? "Dry run: everything was rolled back." : "Done. Ask the tools about your sales now.");
} catch (error) {
  await client.query("rollback").catch(() => {});
  fail(`Nothing was copied: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await client.end();
}
