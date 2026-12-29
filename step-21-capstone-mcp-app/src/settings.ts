// A company's currency, time zone and own review notes. Read from Neon each time,
// never cached: a changed setting must count at once. No row means the defaults.

import type { HasTenant } from "./tenant";
import type { Query } from "./db";
import { InputError } from "./errors";
import { type Plan, mustBeUnchanged } from "./plans";
import { goodReviewNotes } from "./review";

export type Settings = { currency: string; time_zone: string; review_notes: string | null };
/** What a manager may send. An empty review_notes takes the notes off. */
export type SettingsInput = { currency?: string; time_zone?: string; review_notes?: string };
const DEFAULTS: Settings = { currency: "PKR", time_zone: "Asia/Karachi", review_notes: null };

export async function readSettings(q: Query, orgId: string): Promise<Settings> {
  const [row] = await q<Settings>("select currency, time_zone, review_notes from company_settings where org_id = $1", [orgId]);
  return row ?? DEFAULTS;
}

/** "PKR 12,345.50" */
export const money = (amount: number, currency: string) =>
  `${currency} ${amount.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}`;

export async function planSettings(q: Query, t: HasTenant, input: SettingsInput): Promise<Plan<Settings>> {
  const now = await readSettings(q, t.orgId);
  const next: Settings = {
    currency: input.currency ?? now.currency, time_zone: input.time_zone ?? now.time_zone,
    review_notes: input.review_notes === undefined ? now.review_notes : goodReviewNotes(input.review_notes),
  };
  // Postgres works out "today" with this name, so it must know it too.
  const [known] = await q("select 1 from pg_timezone_names where name = $1", [next.time_zone]);
  if (!known) throw new InputError("That time zone isn't known. Use a name such as Asia/Karachi. Nothing was changed.");
  const changes: string[] = [];
  if (next.currency !== now.currency) changes.push(`currency from ${now.currency} to ${next.currency} (prices keep their numbers: nothing is converted)`);
  if (next.time_zone !== now.time_zone) changes.push(`time zone from ${now.time_zone} to ${next.time_zone}`);
  if (next.review_notes !== now.review_notes) {
    const said = (notes: string | null) => (notes === null ? "none" : `"${notes}"`);
    changes.push(`review notes, which everyone in the company can read, from ${said(now.review_notes)} to ${said(next.review_notes)}`);
  }
  return { kind: changes.length ? "change" : "same", summary: `Change your company's ${changes.join(", and ")}.`, shown: JSON.stringify([now.currency, now.time_zone, now.review_notes]), data: next };
}

export async function saveSettings(q: Query, t: HasTenant, input: SettingsInput, shown: string): Promise<Settings> {
  // Take the row's lock first, making the row if the company has none yet.
  await q(`insert into company_settings (org_id, currency, time_zone, updated_by) values ($1, $2, $3, $4)
           on conflict (org_id) do update set updated_at = company_settings.updated_at`, [t.orgId, DEFAULTS.currency, DEFAULTS.time_zone, t.userId]);
  const plan = await planSettings(q, t, input);
  mustBeUnchanged(plan, shown);
  await q("update company_settings set currency = $2, time_zone = $3, review_notes = $5, updated_by = $4, updated_at = now() where org_id = $1",
    [t.orgId, plan.data.currency, plan.data.time_zone, t.userId, plan.data.review_notes]);
  return plan.data;
}
