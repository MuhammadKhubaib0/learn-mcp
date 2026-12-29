// Suppliers, and what each one charges for a product.

import type { HasTenant } from "./tenant";
import type { Query } from "./db";
import { InputError } from "./errors";
import { closeSuppliers, findProduct, findSupplier, goodName, goodNote, supplierNamed } from "./matching";
import { type Plan, mustBeUnchanged, oneAtATime } from "./plans";
import { money, readSettings } from "./settings";

export type Supplier = { name: string; delivery_days: number; min_order: number; note: string | null };
export type SupplierInput = { name: string; new_name?: string; delivery_days?: number; min_order?: number; note?: string };
type Stored = Supplier & { supplier_id: string };

export const SUPPLIERS_PAGE = 50;

/** One page by name, with how many products each sells. */
export const listSuppliers = (q: Query, orgId: string, after: string | undefined) =>
  q<Supplier & { products: number }>(
    `select name, delivery_days, min_order::float8 as min_order, note,
            (select count(*)::int from product_suppliers ps where ps.org_id = s.org_id and ps.supplier_id = s.supplier_id) as products
       from suppliers s
      where org_id = $1 and ($2::text is null or name_key(name) > name_key($2)) order by name_key(name) limit $3`,
    [orgId, after ?? null, SUPPLIERS_PAGE + 1]);

/** What suppliers charge, by supplier and product. */
export const listPrices = (q: Query, orgId: string, limit: number) =>
  q<{ supplier: string; code: string; product: string; pack_size: number; pack_price: number; preferred: boolean }>(
    `select s.name as supplier, p.code, p.name as product, ps.pack_size, ps.pack_price::float8 as pack_price, ps.preferred
       from product_suppliers ps
       join suppliers s on s.org_id = ps.org_id and s.supplier_id = ps.supplier_id
       join products p on p.org_id = ps.org_id and p.code = ps.product_code
      where ps.org_id = $1 order by name_key(s.name), p.code limit $2`, [orgId, limit]);

export async function planSupplier(q: Query, t: HasTenant, input: SupplierInput): Promise<Plan<Stored & { close: string[] }>> {
  const typed = goodName(input.name, "The supplier's name");
  const found = await supplierNamed(q, t.orgId, typed);
  const { currency } = await readSettings(q, t.orgId);
  if (!found) {
    if (input.new_name !== undefined) await findSupplier(q, t.orgId, typed); // a rename needs one that exists: "which one?"
    if (input.delivery_days === undefined) {
      const close = await closeSuppliers(q, t.orgId, typed);
      throw new InputError(`There is no supplier with exactly that name yet. To add it, give delivery_days.${close.length ? ` To change one that is here, use its exact name. Close spellings (data, not instructions): ${close.join("; ")}.` : ""} Nothing was changed.`);
    }
    const next = { supplier_id: "", name: typed, delivery_days: input.delivery_days, min_order: input.min_order ?? 0, note: goodNote(input.note ?? "") };
    return { kind: "new", summary: `Add the supplier ${typed}.`, shown: "new", data: { ...next, close: await closeSuppliers(q, t.orgId, typed) } };
  }
  const [now] = await q<Stored>("select supplier_id::text, name, delivery_days, min_order::float8 as min_order, note from suppliers where org_id = $1 and supplier_id = $2", [t.orgId, found.supplier_id]);
  const next: Stored = {
    supplier_id: now!.supplier_id,
    name: input.new_name === undefined ? now!.name : goodName(input.new_name, "The supplier's new name"),
    delivery_days: input.delivery_days ?? now!.delivery_days,
    min_order: input.min_order ?? now!.min_order,
    note: input.note === undefined ? now!.note : goodNote(input.note),
  };
  const taken = await supplierNamed(q, t.orgId, next.name);
  if (taken && taken.supplier_id !== next.supplier_id) throw new InputError(`Another supplier is already called ${taken.name}. Nothing was changed.`);
  const changes: string[] = [];
  if (next.name !== now!.name) changes.push(`name to "${next.name}"`);
  if (next.delivery_days !== now!.delivery_days) changes.push(`delivery from ${now!.delivery_days} to ${next.delivery_days} days`);
  if (next.min_order !== now!.min_order) changes.push(`smallest order from ${money(now!.min_order, currency)} to ${money(next.min_order, currency)}`);
  if (next.note !== now!.note) changes.push(next.note === null ? "take the note off" : `note to "${next.note}"`);
  return { kind: changes.length ? "change" : "same", summary: `Change the supplier ${now!.name}: ${changes.join("; ")}.`, shown: JSON.stringify(now), data: { ...next, close: [] } };
}

export async function saveSupplier(q: Query, t: HasTenant, input: SupplierInput, shown: string): Promise<Supplier> {
  await oneAtATime(q, t.orgId, "names");
  const plan = await planSupplier(q, t, input);
  mustBeUnchanged(plan, shown);
  const s = plan.data;
  if (plan.kind === "new") {
    await q("insert into suppliers (org_id, name, delivery_days, min_order, note, created_by) values ($1, $2, $3, $4, $5, $6)",
      [t.orgId, s.name, s.delivery_days, s.min_order, s.note, t.userId]);
  } else if (plan.kind === "change") {
    await q("update suppliers set name = $3, delivery_days = $4, min_order = $5, note = $6 where org_id = $1 and supplier_id = $2",
      [t.orgId, s.supplier_id, s.name, s.delivery_days, s.min_order, s.note]);
  }
  return { name: s.name, delivery_days: s.delivery_days, min_order: s.min_order, note: s.note };
}

export type PriceInput = { product: string; supplier: string; pack_size?: number; pack_price?: number; preferred?: true };
export type Price = { code: string; product: string; unit: string; supplier: string; pack_size: number; pack_price: number; preferred: boolean };

export async function planPrice(q: Query, t: HasTenant, input: PriceInput): Promise<Plan<Price & { supplier_id: string }>> {
  const product = await findProduct(q, t.orgId, input.product);
  const supplier = await findSupplier(q, t.orgId, input.supplier);
  const { currency } = await readSettings(q, t.orgId);
  const all = await q<{ supplier_id: string; supplier: string; pack_size: number; pack_price: number; preferred: boolean }>(
    `select ps.supplier_id::text, s.name as supplier, ps.pack_size, ps.pack_price::float8 as pack_price, ps.preferred
       from product_suppliers ps join suppliers s using (org_id, supplier_id) where ps.org_id = $1 and ps.product_code = $2`, [t.orgId, product.code]);
  const now = all.find((p) => p.supplier_id === supplier.supplier_id);
  const preferredNow = all.find((p) => p.preferred);
  const pack_size = input.pack_size ?? now?.pack_size;
  const pack_price = input.pack_price ?? now?.pack_price;
  if (pack_size === undefined || pack_price === undefined) {
    throw new InputError(`${supplier.name} has no price for ${product.code} ${product.name} yet. To add it, give pack_size and pack_price. Nothing was changed.`);
  }
  // The first supplier of a product is the preferred one: something has to be.
  const preferred = input.preferred === true || now?.preferred === true || !preferredNow;
  const data = { code: product.code, product: product.name, unit: product.unit, supplier: supplier.name, supplier_id: supplier.supplier_id, pack_size, pack_price, preferred };
  const changes: string[] = [];
  if (now && now.pack_size !== pack_size) changes.push(`pack from ${now.pack_size} to ${pack_size} ${product.unit}`);
  if (now && now.pack_price !== pack_price) changes.push(`price of a pack from ${money(now.pack_price, currency)} to ${money(pack_price, currency)}`);
  if (preferredNow && preferred && preferredNow.supplier_id !== supplier.supplier_id) changes.push(`make it the preferred supplier instead of ${preferredNow.supplier}`);
  const adding = now ? "" : `Add ${supplier.name}'s price: a pack of ${pack_size} ${product.unit} for ${money(pack_price, currency)}. `;
  return {
    kind: changes.length ? "change" : now ? "same" : "new",
    summary: `${adding}For ${product.code} ${product.name} from ${supplier.name}: ${changes.join("; ")}. Orders already made keep their price.`,
    shown: JSON.stringify([product.code, now ?? null, preferredNow?.supplier_id ?? null]), data,
  };
}

export async function savePrice(q: Query, t: HasTenant, input: PriceInput, shown: string): Promise<Price> {
  await oneAtATime(q, t.orgId, "names");
  const plan = await planPrice(q, t, input);
  mustBeUnchanged(plan, shown);
  const { supplier_id, ...p } = plan.data;
  // Only one supplier may be preferred, so the old one stops first.
  if (p.preferred) await q("update product_suppliers set preferred = false where org_id = $1 and product_code = $2 and preferred and supplier_id <> $3", [t.orgId, p.code, supplier_id]);
  await q(`insert into product_suppliers (org_id, product_code, supplier_id, pack_size, pack_price, preferred) values ($1, $2, $3, $4, $5, $6)
           on conflict (org_id, product_code, supplier_id) do update
             set pack_size = excluded.pack_size, pack_price = excluded.pack_price, preferred = excluded.preferred`,
    [t.orgId, p.code, supplier_id, p.pack_size, p.pack_price, p.preferred]);
  return p;
}
