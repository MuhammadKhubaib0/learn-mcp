// Applies the numbered SQL files in db/migrations/ to a Neon branch, in order,
// each exactly once, and records which ones ran. Runs on YOUR computer with
// Node (not in the Worker):
//   npm run db:migrate             -> your dev branch    (reads .dev.vars)
//   npm run db:migrate:production     -> the graded branch  (reads .dev.vars.production)
//   npm run db:status (or db:status:production) -> list only, change nothing
//
// Plan (why it looks like this):
// 1. Numbered files (0001_name.sql): the order is the filename order, and the
//    number makes it obvious. Every database applies the same files in the same
//    order, so every branch ends up with the same schema (book lesson 19.6).
// 2. A record table, public.schema_migrations, remembers what ran. Each file and
//    its record row are written in ONE transaction: a file that fails leaves
//    nothing behind, and a file that succeeds is never run twice.
// 3. A checksum (SHA-256) of every applied file. If someone edits a file that
//    already ran, the databases would silently differ, so the runner stops. A
//    change always goes in a NEW numbered file.
// 4. An advisory lock: two runs at once (two terminals, a CI job) wait their
//    turn instead of applying the same file twice.
// 5. The DIRECT connection string, not the pooled one: Neon's pooler runs in
//    transaction mode, which doesn't support session advisory locks, and Neon
//    recommends a direct connection for schema migrations.
// 6. Never prints the connection string. It shows only the endpoint and
//    database name, so you can check WHICH branch you are about to change.
// 7. No company is set here, on purpose. Since migration 0008 every company
//    table has FORCED row-level security, and a migration changes the SCHEMA
//    for all companies at once: it has no single company to set. Schema
//    statements (CREATE, ALTER, GRANT, CREATE POLICY) don't read rows, so
//    policies don't affect them. A migration that must READ or WRITE company
//    rows sets the company itself, one company at a time, with
//    set_config('app.tenant_id', <company>, true) inside its transaction, as
//    scripts/seed.ts does. (Our owner, neondb_owner, has BYPASSRLS and would
//    see every row anyway; don't write a migration that depends on that.)

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";

const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR ?? "db/migrations";
const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;
// Any fixed number works; it just has to be the same for every run of this tool.
const LOCK_KEY = 20_261_205;
const statusOnly = process.argv.includes("--status");

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

const url = process.env.MIGRATION_DATABASE_URL;
if (!url || !/^postgres(ql)?:\/\//.test(url)) {
  fail("MIGRATION_DATABASE_URL is missing or not a postgres:// URL. Put the branch's DIRECT connection string in the env file (see .dev.vars.example).");
}
const target = new URL(url);
if (target.hostname.includes("-pooler.")) {
  fail("MIGRATION_DATABASE_URL is the POOLED string (its host has -pooler). Use the direct one: in Neon's Connect dialog, turn Connection pooling off.");
}

interface Migration { file: string; sql: string; checksum: string }

async function readMigrations(): Promise<Migration[]> {
  const files = (await readdir(MIGRATIONS_DIR).catch(() => [] as string[])).filter((f) => f.endsWith(".sql")).sort();
  const seen = new Set<string>();
  const migrations: Migration[] = [];
  for (const file of files) {
    const number = FILE_NAME.exec(file)?.[1];
    if (!number) fail(`${file}: name it like 0001_short_name.sql (4 digits, lowercase, underscores).`);
    if (seen.has(number)) fail(`Two migrations use the number ${number}. Each number is used once.`);
    seen.add(number);
    const sql = await readFile(join(MIGRATIONS_DIR, file), "utf8");
    migrations.push({ file, sql, checksum: createHash("sha256").update(sql).digest("hex") });
  }
  return migrations;
}

const migrations = await readMigrations();
const client = new pg.Client({ connectionString: url });
// pg's docs: always handle "error", or a dropped connection crashes the run with
// an unhandled event instead of a clear message.
client.on("error", (error) => fail(`Lost the connection to Neon: ${error.message}`));
await client.connect();
console.log(`Neon endpoint ${target.hostname.split(".")[0]}, database ${target.pathname.slice(1)}${statusOnly ? " (status only)" : ""}`);

try {
  await client.query("select pg_advisory_lock($1)", [LOCK_KEY]);
  // --status changes nothing, so it only creates the record table on a real run.
  if (!statusOnly) {
    await client.query(`
      create table if not exists public.schema_migrations (
        filename   text        primary key,
        checksum   text        not null,
        applied_at timestamptz not null default now()
      )`);
  }
  const { rows: [{ exists }] } = await client.query<{ exists: boolean }>(
    "select to_regclass('public.schema_migrations') is not null as exists",
  );

  const applied = new Map(
    exists
      ? (await client.query<{ filename: string; checksum: string }>("select filename, checksum from public.schema_migrations")).rows
        .map((row) => [row.filename, row.checksum])
      : [],
  );

  // Refuse to continue if history and files disagree: that means two databases
  // could end up different without anyone noticing.
  for (const [file, checksum] of applied) {
    const onDisk = migrations.find((m) => m.file === file);
    if (!onDisk) fail(`${file} ran on this branch but is no longer in ${MIGRATIONS_DIR}. Restore it; never delete an applied migration.`);
    if (onDisk.checksum !== checksum) fail(`${file} was edited after it ran. Undo the edit and put the change in a new numbered migration.`);
  }

  const pending = migrations.filter((m) => !applied.has(m.file));
  for (const m of migrations) console.log(`  ${applied.has(m.file) ? "✔ applied" : "• pending"}  ${m.file}`);
  if (pending.length === 0) console.log("Nothing to apply: this branch is up to date.");

  if (!statusOnly) {
    for (const m of pending) {
      try {
        await client.query("begin");
        await client.query(m.sql);
        await client.query("insert into public.schema_migrations (filename, checksum) values ($1, $2)", [m.file, m.checksum]);
        await client.query("commit");
        console.log(`  ✔ applied  ${m.file}`);
      } catch (error) {
        await client.query("rollback").catch(() => {});
        fail(`${m.file} failed and was rolled back (nothing from it was kept): ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
} finally {
  await client.query("select pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
  await client.end();
}
