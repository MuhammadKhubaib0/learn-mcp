// Products and their names.
//
// One name belongs to one product in a company. Unique indexes cover product
// names and other names separately; nothing in the database covers both together,
// so every save takes one lock per company first, then checks a new name against
// all codes, names and other names (NOTES.md rule 3).

import type { HasTenant } from "./tenant";
import type { Query } from "./db";
import { InputError } from "./errors";
import { cleanText, goodName } from "./matching";
import { type Plan, mustBeUnchanged, oneAtATime } from "./plans";

export type Product = {
  code: string; name: string; unit: string; reorder_level: number; target_level: number; other_names: string[];
};
export type ProductInput = {
  code: string; name?: string; unit?: string; reorder_level?: number; target_level?: number;
  /** The full list after the save. Left out: the list stays as it is. */
  other_names?: string[];
};

const OTHER_NAMES = `coalesce((select json_agg(o.name order by o.name) from product_other_names o
                      where o.org_id = p.org_id and o.product_code = p.code), '[]')`;

export async function readProduct(q: Query, orgId: string, code: string): Promise<Product | null> {
  const [row] = await q<Product>(
    `select code, name, unit, reorder_level, target_level, ${OTHER_NAMES} as other_names from products p where org_id = $1 and code = $2`, [orgId, code]);
  return row ?? null;
}

export async function planProduct(q: Query, t: HasTenant, input: ProductInput): Promise<Plan<Product>> {
  const code = input.code.toUpperCase();
  const now = await readProduct(q, t.orgId, code);
  const name = input.name === undefined ? now?.name : goodName(input.name, "The product's name");
  const unit = input.unit === undefined ? now?.unit : cleanText(input.unit).toLowerCase();
  const reorder_level = input.reorder_level ?? now?.reorder_level;
  const target_level = input.target_level ?? now?.target_level;
  if (name === undefined || unit === undefined || reorder_level === undefined || target_level === undefined) {
    throw new InputError(`There is no product ${code} yet. To add it, give its name, unit, reorder_level and target_level. To change another product, use that product's code. Nothing was changed.`);
  }
  if (!unit || unit.length > 20 || /\p{Cc}/u.test(unit)) throw new InputError("The unit must be one short word, such as box, bag or bottle. Nothing was changed.");
  if (target_level <= reorder_level) {
    throw new InputError(`target_level (${target_level}) must be higher than reorder_level (${reorder_level}): one is where you want to be, the other is when to order. Nothing was changed.`);
  }

  // The new list, each name once, without the product's own code and name.
  const typed = (input.other_names ?? now?.other_names ?? []).map((n) => goodName(n, "Each other name"));
  const other_names = (await q<{ name: string }>(
    `select name from (select distinct on (name_key(n.name)) n.name, n.at from unnest($1::text[]) with ordinality n(name, at)
                        where name_key(n.name) not in (lower($2), name_key($3)) order by name_key(n.name), n.at) x order by name`,
    [typed, code, name])).map((r) => r.name);

  const [clash] = await q<{ typed: string; code: string; name: string }>(
    `select k.name as typed, p.code, p.name from unnest($3::text[]) k(name) join products p on p.org_id = $1 and p.code <> $2
      where lower(p.code) = name_key(k.name) or name_key(p.name) = name_key(k.name)
         or exists (select 1 from product_other_names o where o.org_id = $1 and o.product_code = p.code and name_key(o.name) = name_key(k.name))
      limit 1`, [t.orgId, code, [code, name, ...other_names]]);
  if (clash) {
    throw new InputError(`"${clash.typed}" already belongs to ${clash.code} ${clash.name}, and one name can't mean two products. Choose another name, or take it off that product first. Nothing was changed.`);
  }

  const next: Product = { code, name, unit, reorder_level, target_level, other_names };
  if (!now) return { kind: "new", summary: `Add ${code} ${name}.`, shown: "new", data: next };
  const changes: string[] = [];
  if (next.name !== now.name) changes.push(`name to "${next.name}"`);
  if (next.unit !== now.unit) changes.push(`unit from ${now.unit} to ${next.unit}`);
  if (next.reorder_level !== now.reorder_level) changes.push(`reorder level from ${now.reorder_level} to ${next.reorder_level}`);
  if (next.target_level !== now.target_level) changes.push(`target level from ${now.target_level} to ${next.target_level}`);
  const added = next.other_names.filter((n) => !now.other_names.includes(n));
  const removed = now.other_names.filter((n) => !next.other_names.includes(n));
  if (added.length) changes.push(`other names, adding ${added.map((n) => `"${n}"`).join(", ")}`);
  if (removed.length) changes.push(`other names, taking off ${removed.map((n) => `"${n}"`).join(", ")}`);
  return { kind: changes.length ? "change" : "same", summary: `Change ${code} ${now.name}: ${changes.join("; ")}.`, shown: JSON.stringify(now), data: next };
}

export async function saveProduct(q: Query, t: HasTenant, input: ProductInput, shown: string): Promise<Product> {
  await oneAtATime(q, t.orgId, "names");
  const plan = await planProduct(q, t, input);
  mustBeUnchanged(plan, shown);
  const p = plan.data;
  if (plan.kind === "same") return p;
  if (plan.kind === "new") {
    await q(`insert into products (org_id, code, name, unit, reorder_level, target_level, created_by) values ($1, $2, $3, $4, $5, $6, $7)`,
      [t.orgId, p.code, p.name, p.unit, p.reorder_level, p.target_level, t.userId]);
  } else {
    await q("update products set name = $3, unit = $4, reorder_level = $5, target_level = $6 where org_id = $1 and code = $2",
      [t.orgId, p.code, p.name, p.unit, p.reorder_level, p.target_level]);
    await q("delete from product_other_names where org_id = $1 and product_code = $2 and name <> all ($3::text[])", [t.orgId, p.code, p.other_names]);
  }
  await q(`insert into product_other_names (org_id, product_code, name) select $1, $2, n from unnest($3::text[]) n
           on conflict (org_id, product_code, name) do nothing`, [t.orgId, p.code, p.other_names]);
  return p;
}

export type ProductPrice = { supplier: string; pack_size: number; pack_price: number; preferred: boolean; delivery_days: number };

/** Who sells it, the preferred supplier first. */
export const productPrices = (q: Query, orgId: string, code: string) =>
  q<ProductPrice>(
    `select s.name as supplier, ps.pack_size, ps.pack_price::float8 as pack_price, ps.preferred, s.delivery_days
       from product_suppliers ps join suppliers s using (org_id, supplier_id)
      where ps.org_id = $1 and ps.product_code = $2 order by ps.preferred desc, s.name limit 50`, [orgId, code]);

/** The product range, by code, for the product list resource. */
export const listProducts = (q: Query, orgId: string, limit: number) =>
  q<{ code: string; name: string; other_names: string[]; unit: string; reorder_level: number; target_level: number }>(
    `select code, name, unit, reorder_level, target_level,
            array(select o.name from product_other_names o where o.org_id = p.org_id and o.product_code = p.code order by o.name) as other_names
       from products p where org_id = $1 order by code limit $2`, [orgId, limit]);
