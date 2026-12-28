// The tenant router: the ONE place that turns a company into a database
// connection (TENANCY.md, decision 1). Tools never call it and never know the
// answer: they call forTenant (src/db.ts), which asks here.
//
// Plan (why it works this way):
// 1. Two tiers. Shared: the shared Neon branch, through the HYPERDRIVE binding.
//    Dedicated: the company's own Neon project, through its OWN Hyperdrive
//    binding (for example HYPERDRIVE_ENTERPRISE), named in the tenants catalog
//    (migration 0009). Each Hyperdrive config has its own connector password,
//    and the Worker holds no connection string at all.
// 2. The catalog lives in the shared database. It is read once per request
//    (src/tenant.ts), as the connector, with the company set for that one
//    transaction, so forced row-level security shows each company only its own
//    row. No row means the shared tier.
// 3. Both tiers get the same protection: one transaction per call, the company
//    set with set_config(..., true), forced row-level security and the same
//    migrations. So even a routing mistake (A's call sent to B's database)
//    finds no A rows there.
// 4. Never fall back. A catalog row naming a binding this Worker doesn't have
//    is an error for the caller, never a quiet switch to the shared database,
//    where the company's data isn't and where a mistake would be worse.
// 5. Binding names, not connection strings, in the catalog: no secret is ever
//    stored in a table, and a row can only point at a database the Worker was
//    deployed with.

import { env } from "cloudflare:workers";
import { type PaidPlan, type PlanId, planInForce } from "./billing-rules";
import { DatabaseError, inTenantTransaction } from "./db";
import type { Tier } from "./tenant";

/** The shared tier's binding. Every dedicated binding is a different name. */
export const SHARED_BINDING = "HYPERDRIVE";
const DEDICATED_BINDING = /^HYPERDRIVE_[A-Z0-9_]{1,40}$/;

/** Where one company's data lives: the tier and the binding to reach it. */
export interface Route {
  tier: Tier;
  database: string; // a Worker binding name, never a connection string
}

export const SHARED_ROUTE: Route = { tier: "shared", database: SHARED_BINDING };

/** What the shared database knows about a company: its route, and (step 20) its plan. */
export interface CompanyRoute extends Route {
  plan: PlanId;
  monthlyCalls: number; // that plan's limit
}
/** Used only when no database is configured, so no tool can do real work. */
const NO_DATABASE: CompanyRoute = { ...SHARED_ROUTE, plan: "free", monthlyCalls: 100 };

// The shared database's connection string, or undefined when this Worker has
// none configured (a test run without a database).
function sharedUrl(): string | undefined {
  const url = env.HYPERDRIVE?.connectionString;
  return url && /^postgres(ql)?:\/\//.test(url) ? url : undefined;
}

/**
 * Reads the company's catalog row and its plan from the shared database, in one
 * query. No plan row, or one that has run out, means Free. Called once per request, before any tool runs. A database problem
 * throws DatabaseError: the request is refused rather than guessed.
 */
export async function routeFor(orgId: string): Promise<CompanyRoute> {
  const url = sharedUrl();
  // No shared database at all (some test runs): there is nowhere to route to,
  // and every data tool will say the database isn't configured.
  if (!url) return NO_DATABASE;
  const [row] = await inTenantTransaction(url, orgId, "read", (query) =>
    query<{ tier: string | null; database_binding: string | null; plan: PaidPlan | null; access_until: Date | null; limits: Record<PlanId, number> }>(
      `select t.tier, t.database_binding, c.plan, c.access_until,
              (select json_object_agg(p.plan, p.monthly_calls) from plans p) as limits
       from (select $1::text as org_id) me
       left join tenants t on t.org_id = me.org_id
       left join company_plans c on c.org_id = me.org_id`,
      [orgId],
    ));
  if (!row) throw new DatabaseError("This company's plan couldn't be read.");
  const plan = planInForce(row.plan ? { plan: row.plan, accessUntil: row.access_until } : undefined);
  const billing = { plan, monthlyCalls: row.limits[plan] };
  if (row.tier === null || row.tier === "shared") return { ...SHARED_ROUTE, ...billing };
  if (row.tier === "dedicated" && row.database_binding && DEDICATED_BINDING.test(row.database_binding)) {
    return { tier: "dedicated", database: row.database_binding, ...billing };
  }
  // The table's CHECK rules make this unreachable; refuse rather than guess.
  throw new DatabaseError("This company's database setting is not valid. Ask the Stockroom team to check it.");
}

// A Hyperdrive binding, as the runtime gives it: an object with a connection string.
function isHyperdrive(value: unknown): value is { connectionString: string } {
  return typeof value === "object" && value !== null && typeof (value as { connectionString?: unknown }).connectionString === "string";
}

/** The connection string for a route: the shared binding, or the company's own. */
export function databaseUrlFor(route: Route): string | undefined {
  if (route.tier === "shared") return env.HYPERDRIVE?.connectionString;
  // A dedicated route must name a dedicated binding, never the shared one.
  if (!DEDICATED_BINDING.test(route.database)) {
    throw new DatabaseError("This company's database setting is not valid. Ask the Stockroom team to check it.");
  }
  // Bindings are looked up by name, so a new enterprise database needs only a
  // wrangler.jsonc entry and a catalog row, no code change.
  const binding = (env as unknown as Record<string, unknown>)[route.database];
  if (!isHyperdrive(binding)) {
    throw new DatabaseError("This company's own database isn't connected to this server yet. Nothing was run. Ask the Stockroom team.");
  }
  return binding.connectionString;
}
