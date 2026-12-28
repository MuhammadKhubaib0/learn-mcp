// Adds the two sample companies (db/seed/sample-companies.ts) to the DEV branch.
//   npm run db:seed
//   npm run db:seed -- <orgId> <orgId>     -> into two companies you signed up yourself
// It only adds rows, and running it again changes nothing. It never runs against
// production: sample data has no place beside a client's.
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import pg from "pg";
import { KARACHI_TRADERS, LAHORE_MART, addSampleCompany } from "../db/seed/sample-companies.ts";

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) fail("MIGRATION_DATABASE_URL is missing. Use npm run db:seed, which reads .dev.vars.");
// Refuse the production branch by comparing the two addresses, not by trusting a file name.
const production = parseEnv(await readFile(".dev.vars.production", "utf8").catch(() => "")).MIGRATION_DATABASE_URL;
if (!production) fail(".dev.vars.production is missing, so I can't check that this isn't the production branch. Nothing was added.");
if (new URL(url).hostname === new URL(production).hostname) fail("This is the production branch. Sample data goes only into dev. Nothing was added.");

const [a = "sample-karachi-traders", b = "sample-lahore-mart"] = process.argv.slice(2);
const client = new pg.Client({ connectionString: url });
await client.connect();
console.log(`Neon endpoint ${new URL(url).hostname.split(".")[0]}`);
try {
  for (const [orgId, company] of [[a, KARACHI_TRADERS], [b, LAHORE_MART]] as const) {
    await client.query("begin");
    await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    await addSampleCompany((sql, params) => client.query(sql, params), orgId, "sample-person", company);
    await client.query("commit");
    console.log(`✔ ${orgId}: ${company.products.length} products, ${company.suppliers.length} supplier(s), ${company.orders.length} order(s), ${company.movements.length} movements`);
  }
} finally {
  await client.end();
}
