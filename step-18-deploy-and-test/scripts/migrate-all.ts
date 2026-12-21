// Applies db/migrations/ to EVERY tenant database in one run: the shared branch
// and each dedicated company's own Neon project (TENANCY.md, rule 3). Runs on
// your computer with Node:
//   npm run db:migrate:all              -> every DEV database      (.dev.vars)
//   npm run db:migrate:all:production      -> every GRADED database   (.dev.vars.production)
//   npm run db:status:all (or db:status:all:production) -> list only, change nothing
//
// Plan (why it looks like this):
// 1. Every database is listed in the env file as an owner string ending in
//    MIGRATION_DATABASE_URL: MIGRATION_DATABASE_URL is the shared branch, and
//    <NAME>_MIGRATION_DATABASE_URL is a dedicated company's database (for
//    example ENTERPRISE_MIGRATION_DATABASE_URL). A new enterprise company is
//    one more line, no code change.
// 2. Check EVERY database first (--status), then change any. migrate.ts stops
//    on a database whose history disagrees with the files (an edited or
//    missing migration), so a problem in the last database is found before the
//    first one has changed, and no database ends up a version ahead of another
//    because of a problem we could have seen.
// 3. Then apply, shared first, one database at a time, stopping at the first
//    failure. Each migration file is one transaction in each database, so a
//    failure leaves that database exactly at the last good file; run again
//    after fixing and it continues where it stopped.
// 4. It reuses migrate.ts for each database (same checksums, lock and record
//    table), with MIGRATION_DATABASE_URL set to that database's string, and
//    never prints a connection string, only each database's name and endpoint.

import { spawnSync } from "node:child_process";

const statusOnly = process.argv.includes("--status");

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

const KEY = /^(?:([A-Z][A-Z0-9]*)_)?MIGRATION_DATABASE_URL$/;
const databases = Object.keys(process.env)
  .map((key) => ({ key, match: KEY.exec(key) }))
  .filter((d): d is { key: string; match: RegExpExecArray } => d.match !== null && !!process.env[d.key])
  .map(({ key, match }) => ({ key, name: match[1] ? match[1].toLowerCase() : "shared" }))
  // The shared database first, then the dedicated ones in name order.
  .sort((a, b) => (a.name === "shared" ? -1 : b.name === "shared" ? 1 : a.name.localeCompare(b.name)));

if (!databases.some((d) => d.name === "shared")) fail("MIGRATION_DATABASE_URL (the shared branch) is missing from the env file.");

function run(key: string, status: boolean): boolean {
  const result = spawnSync(process.execPath, ["scripts/migrate.ts", ...(status ? ["--status"] : [])], {
    // Only this database's owner string is passed on, under the name migrate.ts reads.
    env: { ...process.env, MIGRATION_DATABASE_URL: process.env[key] ?? "" },
    stdio: "inherit",
  });
  return result.status === 0;
}

console.log(`Tenant databases: ${databases.map((d) => d.name).join(", ")}\n`);

for (const d of databases) {
  console.log(`── ${d.name} (${d.key}) ── check`);
  if (!run(d.key, true)) fail(`${d.name}: its migration history disagrees with db/migrations. Nothing was changed anywhere.`);
}
if (statusOnly) process.exit(0);

for (const d of databases) {
  console.log(`\n── ${d.name} ── apply`);
  if (!run(d.key, false)) fail(`${d.name} failed. Databases before it are up to date; fix the problem and run again.`);
}
console.log(`\n✔ Every tenant database (${databases.length}) has every migration.`);
