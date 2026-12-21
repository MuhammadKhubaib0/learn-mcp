// Gives the connector role (stockroom_app, made by migration 0006) a new random
// password on ONE Neon branch, and writes its connection string into a
// git-ignored env file. Runs on your computer as the owner role:
//   npm run db:connector              -> dev branch:  .dev.vars gets
//        CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE (wrangler dev and tests)
//   npm run db:connector:production      -> graded branch: .dev.vars.production gets
//        CONNECTOR_DATABASE_URL (the origin for `wrangler hyperdrive create`)
//   npm run db:connector:enterprise   -> the enterprise project's dev branch:
//        .dev.vars gets CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE
//   npm run db:connector:enterprise:production -> its production branch:
//        .dev.vars.production gets ENTERPRISE_CONNECTOR_DATABASE_URL
//   (--from names the owner string to use; MIGRATION_DATABASE_URL by default.)
//
// Plan (why it looks like this):
// 1. The password never appears anywhere you can see it: not on screen, not in
//    chat, not in Git. It goes from memory straight into the git-ignored file.
// 2. One password per branch: Neon roles and passwords belong to a branch, so dev
//    and production never share a credential. Running it again rotates the
//    password (then update Hyperdrive too, for the graded branch).
// 3. The connector string is the owner's DIRECT string with the user and password
//    swapped: same endpoint, same sslmode=verify-full. Direct, because Hyperdrive
//    does the pooling itself (Cloudflare's Neon guide).

import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";

const ROLE = "stockroom_app";

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function arg(name: string): string {
  const i = process.argv.indexOf(name);
  const value = i >= 0 ? process.argv[i + 1] : undefined;
  if (!value) fail(`Missing ${name}. Use the npm scripts: npm run db:connector (or db:connector:production).`);
  return value;
}

const outFile = arg("--out");
const key = arg("--key");
// Only ever write into a git-ignored env file (.gitignore covers .dev.vars and .dev.vars.*).
if (!/^\.dev\.vars(\.[a-z0-9-]+)?$/.test(outFile) || outFile === ".dev.vars.example") {
  fail(`--out must be .dev.vars or .dev.vars.<name> (git-ignored), not ${outFile}.`);
}
if (!/^[A-Z][A-Z0-9_]*$/.test(key)) fail(`--key must be an env variable name, not ${key}.`);

const fromKey = process.argv.includes("--from") ? arg("--from") : "MIGRATION_DATABASE_URL";
if (!/^([A-Z][A-Z0-9]*_)?MIGRATION_DATABASE_URL$/.test(fromKey)) fail(`--from must name an owner string such as ENTERPRISE_MIGRATION_DATABASE_URL, not ${fromKey}.`);
const ownerUrl = process.env[fromKey];
if (!ownerUrl || !/^postgres(ql)?:\/\//.test(ownerUrl)) fail(`${fromKey} (the owner's DIRECT string) is missing.`);
const target = new URL(ownerUrl);
if (target.hostname.includes("-pooler.")) fail(`${fromKey} is the pooled string; use the direct one.`);

// 32 random bytes in base64url: about 256 bits, far above Neon's minimum, and
// only letters, digits, - and _, so it needs no escaping in a URL or in SQL.
const password = randomBytes(32).toString("base64url");

const client = new pg.Client({ connectionString: ownerUrl });
client.on("error", (error) => fail(`Lost the connection to Neon: ${error.message}`));
await client.connect();
const endpoint = target.hostname.split(".")[0];
try {
  const { rowCount } = await client.query("select 1 from pg_roles where rolname = $1", [ROLE]);
  if (!rowCount) fail(`${ROLE} doesn't exist on ${endpoint}. Run the migrations on this branch first (0006 creates it).`);
  // ALTER ROLE can't take $1 parameters, so the password is quoted with pg's own
  // escaping. It is never logged: no console output contains it.
  await client.query(`alter role ${ROLE} with password ${client.escapeLiteral(password)}`);
} finally {
  await client.end();
}

const connector = new URL(ownerUrl);
connector.username = ROLE;
connector.password = password;
const line = `${key}=${connector.toString()}`;

// Replace the key's line if it is there, otherwise add it at the end.
const before = await readFile(outFile, "utf8").catch(() => "");
const lines = before.split(/\r?\n/);
const at = lines.findIndex((l) => l.startsWith(`${key}=`));
if (at >= 0) lines[at] = line;
else {
  if (lines.at(-1) === "") lines.pop();
  lines.push(`# The connector role (${ROLE}) on ${endpoint}, written by scripts/set-connector-password.ts.`, line);
}
await writeFile(outFile, lines.join("\n").replace(/\n*$/, "\n"));

console.log(`✔ ${ROLE} on ${endpoint} has a new password; ${key} written to ${outFile} (not shown).`);
