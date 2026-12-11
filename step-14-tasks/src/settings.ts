// Each company's own settings: currency, the month its fiscal year starts and
// its large-sale threshold (book lesson 19.11). Stored in Neon, cached in KV.
//
// Plan (why it works this way):
// 1. Neon is the source of truth: one row per company in company_settings
//    (migration 0010), under the same forced row-level security as every
//    company table, reached only through forTenant. So a dedicated company's
//    settings live in its own database, and this file never knows which.
// 2. Workers KV is a CACHE in front of it, because settings are read far more
//    often than they change. The key is built ONLY with tenantKey(tenant,
//    "settings") -> "org:<orgId>:settings", so two companies can never share
//    an entry. The cached value also carries its orgId, checked on every read:
//    a value that names another company is thrown away, never used.
// 3. A change writes Neon FIRST (committed), THEN deletes the cache entry. The
//    next read misses and refills from Neon. Never the other way round: a
//    delete before the commit could be refilled with the old row.
// 4. KV entries expire after 60 seconds (KV's minimum TTL), which bounds how
//    stale any copy can be: KV is eventually consistent across Cloudflare's
//    locations, and a read that raced the update could put the old row back.
//    Worst case, another location shows the old settings for about a minute.
// 5. "Not set yet" is never cached and never filled with a default: an admin
//    sets the settings, and until then the tools say so plainly.

import { env } from "cloudflare:workers";
import { z } from "zod";
import type { Query } from "./db";
import { type HasTenant, tenantKey } from "./tenant";

export const CURRENCIES = ["PKR", "USD", "AED", "SAR", "GBP", "EUR"] as const;
export const CACHE_TTL_SECONDS = 60; // KV's minimum, and our staleness bound

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** One company's settings, as the tools return them. */
export const SettingsSchema = z.object({
  currency: z.enum(CURRENCIES),
  fiscal_year_start_month: z.number().int().min(1).max(12),
  sales_threshold_cents: z.number().int().min(0),
  updated_by: z.string(),
  updated_at: z.string(),
});
export type Settings = z.infer<typeof SettingsSchema>;

// What sits in KV: the settings plus the company they belong to.
const CachedSchema = SettingsSchema.extend({ orgId: z.string() });

/** The one KV key for a company's settings. Never write it by hand. */
export const settingsKey = (tenant: HasTenant) => tenantKey(tenant, "settings");

type Row = { currency: string; fiscal_year_start_month: number; sales_threshold_cents: string; updated_by: string; updated_at: string };
const SELECT = `select currency, fiscal_year_start_month, sales_threshold_cents::text as sales_threshold_cents, updated_by,
                       to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at
                  from company_settings where org_id = $1`;

function fromRow(row: Row): Settings {
  return SettingsSchema.parse({ ...row, fiscal_year_start_month: Number(row.fiscal_year_start_month), sales_threshold_cents: Number(row.sales_threshold_cents) });
}

/** Reads the cache. A miss, a broken value or another company's value all count as a miss. */
export async function readCache(tenant: HasTenant): Promise<Settings | null> {
  const key = settingsKey(tenant);
  const raw = await env.SETTINGS.get(key, "json").catch(() => null);
  const parsed = CachedSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { orgId, ...settings } = parsed.data;
  if (orgId !== tenant.orgId) {
    // Should be impossible (the key starts with the company). If it ever
    // happens, drop it rather than show one company another's settings.
    await env.SETTINGS.delete(key).catch(() => {});
    return null;
  }
  return settings;
}

export async function writeCache(tenant: HasTenant, settings: Settings): Promise<void> {
  await env.SETTINGS.put(settingsKey(tenant), JSON.stringify({ orgId: tenant.orgId, ...settings }), { expirationTtl: CACHE_TTL_SECONDS });
}

export async function clearCache(tenant: HasTenant): Promise<void> {
  await env.SETTINGS.delete(settingsKey(tenant));
}

/** The settings row from Neon, inside the caller's transaction. null = not set yet. */
export async function loadSettings(query: Query, tenant: HasTenant): Promise<Settings | null> {
  const rows = await query<Row>(SELECT, [tenant.orgId]);
  return rows[0] ? fromRow(rows[0]) : null;
}

export interface SettingsChange {
  currency?: (typeof CURRENCIES)[number];
  fiscal_year_start_month?: number;
  sales_threshold_cents?: number;
}

/**
 * Adds or changes the caller's company's row, in a WRITE transaction. Fields
 * left out keep their value; a company setting them for the first time must
 * give all three (no silent defaults). Returns the row as saved, or the names
 * of the missing fields.
 */
export async function saveSettings(query: Query, tenant: HasTenant, change: SettingsChange): Promise<{ saved: Settings } | { missing: string[] }> {
  // Lock the row (if any) so two admins saving at once apply one after the other.
  const current = (await query<Row>(`${SELECT} for update`, [tenant.orgId]))[0];
  const next = {
    currency: change.currency ?? current?.currency,
    fiscal_year_start_month: change.fiscal_year_start_month ?? (current ? Number(current.fiscal_year_start_month) : undefined),
    sales_threshold_cents: change.sales_threshold_cents ?? (current ? Number(current.sales_threshold_cents) : undefined),
  };
  const missing = Object.entries(next).filter(([, v]) => v === undefined).map(([k]) => (k === "sales_threshold_cents" ? "sales_threshold" : k));
  if (missing.length > 0) return { missing };

  // org_id comes from the tenant context; the policy's WITH CHECK refuses any other.
  const rows = await query<Row>(
    `insert into company_settings (org_id, currency, fiscal_year_start_month, sales_threshold_cents, updated_by)
     values ($1, $2, $3, $4, $5)
     on conflict (org_id) do update
        set currency = excluded.currency,
            fiscal_year_start_month = excluded.fiscal_year_start_month,
            sales_threshold_cents = excluded.sales_threshold_cents,
            updated_by = excluded.updated_by,
            updated_at = now()
     returning currency, fiscal_year_start_month, sales_threshold_cents::text as sales_threshold_cents, updated_by,
               to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at`,
    [tenant.orgId, next.currency, next.fiscal_year_start_month, next.sales_threshold_cents, tenant.userId],
  );
  return { saved: fromRow(rows[0]!) };
}

/** "PKR 50,000" for the text the model reads. */
export function money(currency: string, cents: number): string {
  return `${currency} ${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}
