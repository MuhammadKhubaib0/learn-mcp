// For the Better Auth CLI ONLY, never deployed: it reads this file to learn our
// plugins and writes the SQL migration in migrations/.
//
// Why a separate file: the CLI runs in Node.js on your machine, where the
// Worker's D1 binding (env.DB) doesn't exist. Instead we hand it an EMPTY,
// in-memory SQLite database from Node's built-in node:sqlite. D1 is SQLite too,
// so the CLI compares our plugins with an empty database and writes the
// CREATE TABLE statements D1 needs. Nothing is saved anywhere but the SQL file.
//
//   npx.cmd auth generate --config auth.schema.ts --output migrations/0001_better_auth.sql --yes

import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { schemaOptions } from "./src/auth-options";

export const auth = betterAuth({
  database: new DatabaseSync(":memory:"),
  // The URLs only shape tokens and links, not tables, so loopback URLs work here.
  // baseURL is needed anyway: the OAuth provider builds its issuer URL from it.
  baseURL: "http://localhost:8787",
  ...schemaOptions("http://localhost:8787/mcp"),
});
