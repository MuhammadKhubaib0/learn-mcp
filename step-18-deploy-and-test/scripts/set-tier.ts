// Puts a company on a tier, in the tenants catalog (migration 0009) on the
// SHARED database. Operator-only: runs on your computer as the owner, never
// from the Worker or a tool. Usage:
//   npm run db:tier -- --org <orgId> --tier dedicated --binding HYPERDRIVE_ENTERPRISE --reason "Contract requires its own database"
//   npm run db:tier -- --org <orgId> --tier shared --reason "Moved back to the shared plan"
//   npm run db:tier -- --org <orgId> --show
//   (db:tier reads .dev.vars; db:tier:production reads .dev.vars.production)
//
// Plan (why it looks like this):
// 1. The catalog only POINTS at a database; it doesn't move data. Before you
//    mark a company dedicated, its data must be in its own database (seed it
//    with npm run db:seed:enterprise), and the Worker must have the binding
//    (wrangler.jsonc) deployed. The script warns if the company still has rows
//    in the shared database, because they'd become invisible to it.
// 2. A reason is required: a company moves tiers only for a reason we can write
//    down (book lessons 18.9 and 19.7).
// 3. Like every script here, it sets the company per transaction before
//    touching the row, so it works under row-level security too.
// 4. The org ID and every value are $n parameters, never pasted into SQL.

import pg from "pg";

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const org = value("--org");
const show = args.includes("--show");
const tier = value("--tier");
const binding = value("--binding") ?? null;
const reason = value("--reason");

if (!org || !/^[A-Za-z0-9_-]{3,64}$/.test(org)) fail("--org <orgId> is required (letters, digits, - or _).");
if (!show) {
  if (tier !== "shared" && tier !== "dedicated") fail("--tier must be shared or dedicated.");
  if (tier === "dedicated" && (!binding || !/^HYPERDRIVE_[A-Z0-9_]{1,40}$/.test(binding))) {
    fail("A dedicated company needs --binding HYPERDRIVE_<NAME>, the Worker binding for its own database.");
  }
  if (tier === "shared" && binding) fail("A shared company has no --binding.");
  if (!reason || reason.length < 5) fail('--reason "<why>" is required (at least 5 characters).');
}

const url = process.env.MIGRATION_DATABASE_URL;
if (!url || !/^postgres(ql)?:\/\//.test(url)) fail("MIGRATION_DATABASE_URL (the shared branch's owner string) is missing.");

const client = new pg.Client({ connectionString: url });
client.on("error", (error) => fail(`Lost the connection to Neon: ${error.message}`));
await client.connect();
console.log(`Shared catalog on Neon endpoint ${new URL(url).hostname.split(".")[0]}`);
try {
  await client.query("begin");
  await client.query("select set_config('app.tenant_id', $1, true)", [org]);
  if (!show) {
    if (tier === "dedicated") {
      const { rows: [{ n }] } = await client.query<{ n: number }>("select count(*)::int as n from orders where org_id = $1", [org]);
      if (n > 0) console.log(`⚠ This company has ${n} orders in the SHARED database. After this change it will no longer see them; copy them to its own database first if they matter.`);
    }
    await client.query(
      `insert into tenants (org_id, tier, database_binding, reason) values ($1, $2, $3, $4)
       on conflict (org_id) do update set tier = excluded.tier, database_binding = excluded.database_binding,
                                          reason = excluded.reason, updated_at = now()`,
      [org, tier, binding, reason],
    );
  }
  const { rows } = await client.query("select org_id, tier, database_binding, reason, updated_at from tenants where org_id = $1", [org]);
  await client.query("commit");
  console.log(rows[0] ? rows[0] : `No catalog row for ${org}: it is on the shared tier (the default).`);
} catch (error) {
  await client.query("rollback").catch(() => {});
  fail(error instanceof Error ? error.message : String(error));
} finally {
  await client.end();
}
