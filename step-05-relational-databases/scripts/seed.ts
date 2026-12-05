// Copies the demo company's sales into YOUR company, so your signed-in account
// sees data when the tools ask Neon. Runs on your computer with Node:
//   npm run db:seed -- --org <yourOrgId>              -> dev branch    (.dev.vars)
//   npm run db:seed:step-05 -- --org <yourOrgId>      -> graded branch (.dev.vars.step-05)
//   add --dry-run to see what it would copy, then undo everything.
//
// Where the org ID comes from: call the whoami tool in Claude (or ChatGPT) on
// the server you'll use; it shows your orgId. Locally (wrangler dev) and
// deployed are different auth databases, so they give different org IDs.
//
// Plan (why it looks like this):
// 1. Plain INSERT ... SELECT inside Postgres: the rows never travel through
//    this script, and the copy is exact.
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
if (!args.includes("--org") || !org) fail("Say which company to copy into: npm run db:seed -- --org <yourOrgId> (whoami shows it).");
// Better Auth's org IDs are letters and digits; this also keeps out spaces,
// quotes and anything else that isn't an ID.
if (!/^[A-Za-z0-9_-]{8,64}$/.test(org)) fail(`"${org}" doesn't look like an org ID (8 to 64 letters, digits, - or _).`);
if (org === DEMO_ORG) fail("That is the demo company itself; pass YOUR org ID.");

const url = process.env.MIGRATION_DATABASE_URL;
if (!url || !/^postgres(ql)?:\/\//.test(url)) fail("MIGRATION_DATABASE_URL is missing. See .dev.vars.example.");

// Each table: columns to copy (org_id is replaced by the target company).
const TABLES: Array<[table: string, columns: string]> = [
  ["staging.flat_sales", "row_no, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity"],
  ["categories", "category_id, name"],
  ["customers", "customer_id, name, email, city"],
  ["products", "product_id, name, category_id, list_price_cents"],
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
    const result = await client.query(
      `insert into ${table} (org_id, ${columns})
       select $1, ${columns} from ${table} where org_id = $2
       on conflict do nothing`,
      [org, DEMO_ORG],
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
