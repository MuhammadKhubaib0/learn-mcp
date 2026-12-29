// Stock: always the sum of the movements, never a stored number (NOTES.md
// rules 1 and 2). A product's row is locked while a movement is added, so two
// people can't take the last box.

import type { HasTenant } from "./tenant";
import type { Query } from "./db";
import { InputError } from "./errors";
import { findProduct } from "./matching";
import { type Plan, mustBeUnchanged } from "./plans";
import { orderLabel } from "./purchase-orders";
import { dayOf, localTime } from "./dates";
import { readSettings } from "./settings";

export type StockStatus = "not_counted" | "out" | "low" | "ok";
export type StockRow = {
  code: string; name: string; unit: string;
  /** null until the first count: never shown as zero. */
  stock: number | null;
  on_order: number; reorder_level: number; target_level: number; status: StockStatus;
};

// Every product of company $1 with its stock, and what is still to come:
// ordered minus received, on orders that are waiting or approved. Waiting ones
// count too, or the review would suggest the same order twice.
const STOCK = `
  select p.code, p.name, p.unit, p.reorder_level, p.target_level, m.stock::float8 as stock, coalesce(c.on_order, 0)::float8 as on_order,
         case when m.stock is null then 'not_counted' when m.stock = 0 then 'out' when m.stock <= p.reorder_level then 'low' else 'ok' end as status
    from products p
    left join (select product_code, sum(change) as stock from stock_movements where org_id = $1 group by product_code) m on m.product_code = p.code
    left join (select l.product_code, sum(greatest(l.quantity - coalesce(r.received, 0), 0)) as on_order
                 from purchase_order_lines l
                 join purchase_orders o on o.org_id = l.org_id and o.order_number = l.order_number and o.status in ('waiting', 'approved')
                 left join (select order_number, product_code, sum(change) as received from stock_movements
                             where org_id = $1 and order_number is not null group by order_number, product_code) r
                   on r.order_number = l.order_number and r.product_code = l.product_code
                where l.org_id = $1 group by l.product_code) c on c.product_code = p.code
   where p.org_id = $1`;

export const STOCK_PAGE = 50;

export async function listStock(q: Query, orgId: string, status: "low" | "out" | "not_counted" | undefined, after: string | undefined) {
  const wanted = status === "low" ? ["low", "out"] : status ? [status] : null; // nothing left is also low
  const rows = await q<StockRow & { total: number }>(
    `select code, name, unit, stock, on_order, reorder_level, target_level, status, total
       from (select s.*, count(*) over ()::int as total from (${STOCK}) s where $2::text[] is null or status = any ($2)) x
      where $3::text is null or code > $3 order by code limit $4`, [orgId, wanted, after ?? null, STOCK_PAGE + 1]);
  const total = rows[0]?.total ?? 0;
  const products = rows.slice(0, STOCK_PAGE).map(({ total: _total, ...row }) => row);
  return { products, total, next_cursor: rows.length > STOCK_PAGE ? products.at(-1)!.code : null };
}

export async function stockOf(q: Query, orgId: string, code: string): Promise<StockRow> {
  const [row] = await q<StockRow>(`select code, name, unit, stock, on_order, reorder_level, target_level, status from (${STOCK} and p.code = $2) s`, [orgId, code]);
  return row!;
}

const MOVEMENT = `movement_id::text, type, abs(change) as quantity, change, order_number, recorded_by,
  to_char(recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as recorded_at`;
export type Movement = {
  movement_id: string; type: "opening" | "in" | "out" | "damaged" | "correction"; quantity: number; change: number;
  order_number: number | null; recorded_by: string; recorded_at: string;
};

export const recentMovements = (q: Query, orgId: string, code: string) =>
  q<Movement>(`select ${MOVEMENT} from stock_movements where org_id = $1 and product_code = $2 order by stock_movements.recorded_at desc limit 10`, [orgId, code]);

// ---- Recording goods in, out, damaged, and the first count ---------------------------

export type MovementInput = {
  product: string; type: "opening" | "in" | "out" | "damaged"; quantity: number;
  /** The number of an approved purchase order. */
  order?: number;
  idempotency_key: string;
  /** The person said: yes, this is a second one. */
  separate?: boolean;
};
export type Recorded = {
  /** saved: a new row. repeat: this very request was saved before. look_alike: nothing saved, ask first. */
  kind: "saved" | "repeat" | "look_alike";
  time_zone: string;
  movement: Movement; code: string; name: string; unit: string; stock: number;
  /** The same movement recorded earlier the same day, to mention. */
  earlier?: Movement;
  /** For a delivery: ordered and received so far on that order. */
  delivery?: { ordered: number; received: number };
};

const LOOK_ALIKE_MINUTES = 10;

async function lockedStock(q: Query, orgId: string, code: string): Promise<{ stock: number; opening?: Movement }> {
  await q("select 1 from products where org_id = $1 and code = $2 for update", [orgId, code]);
  const [sum] = await q<{ stock: number }>("select coalesce(sum(change), 0)::float8 as stock from stock_movements where org_id = $1 and product_code = $2", [orgId, code]);
  const [opening] = await q<Movement>(`select ${MOVEMENT} from stock_movements where org_id = $1 and product_code = $2 and type = 'opening'`, [orgId, code]);
  return { stock: sum!.stock, opening };
}

export async function recordMovement(q: Query, t: HasTenant, input: MovementInput): Promise<Recorded> {
  const { code, name, unit } = await findProduct(q, t.orgId, input.product);
  const order = input.order ?? null;
  const change = input.type === "out" || input.type === "damaged" ? -input.quantity : input.quantity;
  if (input.quantity === 0 && input.type !== "opening") throw new InputError("The quantity must be at least 1. Only a first count can be 0. Nothing was saved.");
  if (order !== null && input.type !== "in") throw new InputError("Only goods in can belong to a purchase order. Nothing was saved.");

  const { time_zone } = await readSettings(q, t.orgId);
  // From here on, nobody else can add a movement for this product.
  const { stock, opening } = await lockedStock(q, t.orgId, code);
  const about = { code, name, unit, time_zone };

  const [first] = await q<Movement & { product_code: string }>(`select product_code, ${MOVEMENT} from stock_movements where org_id = $1 and idempotency_key = $2`, [t.orgId, input.idempotency_key]);
  if (first) {
    const { product_code, ...movement } = first;
    const same = product_code === code && movement.type === input.type && movement.change === change && movement.order_number === order;
    if (!same) throw new InputError("This idempotency_key was already used for a different movement, so nothing was saved. Use a new key for each real event.");
    return { kind: "repeat", movement, ...about, stock };
  }

  if (input.type === "opening" && opening) {
    throw new InputError(`${code} ${name} was already counted: ${opening.quantity} ${unit} on ${dayOf(localTime(opening.recorded_at, time_zone))}. The first count is entered once. If the number is wrong, a manager can fix it with correct_stock. Nothing was saved.`);
  }
  if (input.type !== "opening" && !opening) {
    throw new InputError(`${code} ${name} hasn't been counted yet, so there is no stock to add to or take from. Count the shelf first and record it with type opening. Nothing was saved.`);
  }

  let ordered: number | undefined;
  if (order !== null) {
    const [line] = await q<{ status: string; ordered: number | null }>(
      `select o.status, l.quantity as ordered from purchase_orders o
         left join purchase_order_lines l on l.org_id = o.org_id and l.order_number = o.order_number and l.product_code = $3
        where o.org_id = $1 and o.order_number = $2 for share of o`, [t.orgId, order, code]);
    if (!line) throw new InputError(`There is no purchase order ${orderLabel(order)}. Nothing was saved.`);
    if (line.status !== "approved") throw new InputError(`${orderLabel(order)} is ${line.status === "waiting" ? "still waiting for a manager's approval" : "cancelled"}, so goods can't be received on it. Nothing was saved.`);
    if (line.ordered === null) throw new InputError(`${code} ${name} isn't on ${orderLabel(order)}. Check the order, or record it without a purchase order. Nothing was saved.`);
    ordered = line.ordered;
  }

  const LIKE = "org_id = $1 and product_code = $2 and type = $3 and change = $4 and order_number is not distinct from $5";
  const like = [t.orgId, code, input.type, change, order];
  if (input.type !== "opening" && !input.separate) {
    const [twin] = await q<Movement>(
      `select ${MOVEMENT} from stock_movements where ${LIKE} and stock_movements.recorded_at > now() - make_interval(mins => $6)
        order by stock_movements.recorded_at desc limit 1`, [...like, LOOK_ALIKE_MINUTES]);
    if (twin) return { kind: "look_alike", movement: twin, ...about, stock };
  }
  if (stock + change < 0) {
    throw new InputError(stock === 0
      ? `There are no ${name} left in stock, so nothing was saved. If there are some on the shelf, a manager can fix the number with correct_stock.`
      : `Only ${stock} ${unit} of ${name} are in stock, so ${input.quantity} can't go out. Nothing was saved. If the shelf says otherwise, a manager can fix the number with correct_stock.`);
  }

  const [earlier] = await q<Movement>(
    `select ${MOVEMENT} from stock_movements where ${LIKE} and (stock_movements.recorded_at at time zone $6)::date = (now() at time zone $6)::date
      order by stock_movements.recorded_at desc limit 1`, [...like, time_zone]);
  // The key is unique in the company. If another product's movement took it a
  // moment ago, no row comes back.
  const [saved] = await q<Movement>(
    `insert into stock_movements (org_id, product_code, type, change, order_number, idempotency_key, recorded_by)
     values ($1, $2, $3, $4, $5, $6, $7) on conflict (org_id, idempotency_key) do nothing returning ${MOVEMENT}`,
    [...like, input.idempotency_key, t.userId]);
  if (!saved) throw new InputError("This idempotency_key was already used for a different movement, so nothing was saved. Use a new key for each real event.");

  let delivery: Recorded["delivery"];
  if (order !== null) {
    const [sum] = await q<{ received: number }>("select sum(change)::float8 as received from stock_movements where org_id = $1 and order_number = $2 and product_code = $3", [t.orgId, order, code]);
    delivery = { ordered: ordered!, received: sum!.received };
  }
  return { kind: "saved", movement: saved, ...about, stock: stock + change, earlier, delivery };
}

// ---- Correcting a wrong number (managers) ----------------------------------------------

export type Correction = { code: string; name: string; unit: string; before: number; after: number };

export async function planCorrection(q: Query, t: HasTenant, input: { product: string; counted: number }): Promise<Plan<Correction>> {
  const product = await findProduct(q, t.orgId, input.product);
  const { stock } = await stockOf(q, t.orgId, product.code);
  if (stock === null) throw new InputError(`${product.code} ${product.name} hasn't been counted yet, so there is nothing to correct. Record the first count with record_movement, type opening. Nothing was changed.`);
  const difference = input.counted - stock;
  return {
    kind: difference === 0 ? "same" : "change",
    summary: `Correct the stock of ${product.code} ${product.name} from ${stock} to ${input.counted} ${product.unit} (${difference > 0 ? "+" : ""}${difference}).`,
    shown: `${product.code}:${stock}`,
    data: { ...product, before: stock, after: input.counted },
  };
}

export async function correctStock(q: Query, t: HasTenant, input: { product: string; counted: number }, shown: string): Promise<Correction> {
  await lockedStock(q, t.orgId, (await findProduct(q, t.orgId, input.product)).code);
  const plan = await planCorrection(q, t, input);
  mustBeUnchanged(plan, shown);
  const { code, before, after } = plan.data;
  if (plan.kind === "change") {
    await q("insert into stock_movements (org_id, product_code, type, change, idempotency_key, recorded_by) values ($1, $2, 'correction', $3, $4, $5)",
      [t.orgId, code, after - before, crypto.randomUUID(), t.userId]);
  }
  return plan.data;
}

// ---- What to reorder --------------------------------------------------------------------

/**
 * How much to order: up to the target, minus what is here, minus what is still
 * coming, rounded UP to full packs. Worked out here, never by the model.
 */
export function orderQuantity(p: { target: number; stock: number; onOrder: number; packSize: number }): number {
  const needed = p.target - p.stock - p.onOrder;
  return needed <= 0 ? 0 : Math.ceil(needed / p.packSize) * p.packSize;
}

export type ReorderLine = {
  code: string; name: string; unit: string; stock: number; on_order: number; reorder_level: number; target_level: number;
  order_quantity: number; packs: number; pack_size: number; pack_price: number; line_total: number;
};
export type ReorderGroup = { supplier: string; delivery_days: number; min_order: number; total: number; below_min_order: boolean; lines: ReorderLine[] };
type Brief = { code: string; name: string; unit: string };
export type Review = {
  suppliers: ReorderGroup[];
  no_supplier: Array<Brief & { stock: number; needed: number }>;
  already_ordered: Array<Brief & { stock: number; on_order: number }>;
  not_counted: Brief[];
  truncated: boolean;
};
export const REVIEW_LIMIT = 100;

const cents = (n: number) => Math.round(n * 100) / 100;

export async function reviewReorders(q: Query, orgId: string): Promise<Review> {
  const rows = await q<StockRow & { supplier: string | null; delivery_days: number; min_order: number; pack_size: number; pack_price: number }>(
    `select s.*, su.name as supplier, su.delivery_days, su.min_order::float8 as min_order, ps.pack_size, ps.pack_price::float8 as pack_price
       from (${STOCK}) s
       left join product_suppliers ps on ps.org_id = $1 and ps.product_code = s.code and ps.preferred
       left join suppliers su on su.org_id = $1 and su.supplier_id = ps.supplier_id
      where s.status <> 'ok' order by su.name, s.code limit $2`, [orgId, REVIEW_LIMIT + 1]);
  const review: Review = { suppliers: [], no_supplier: [], already_ordered: [], not_counted: [], truncated: rows.length > REVIEW_LIMIT };
  for (const r of rows.slice(0, REVIEW_LIMIT)) {
    const brief = { code: r.code, name: r.name, unit: r.unit };
    if (r.stock === null) { review.not_counted.push(brief); continue; }
    const needed = r.target_level - r.stock - r.on_order;
    if (needed <= 0) { review.already_ordered.push({ ...brief, stock: r.stock, on_order: r.on_order }); continue; }
    if (r.supplier === null) { review.no_supplier.push({ ...brief, stock: r.stock, needed }); continue; }
    const order_quantity = orderQuantity({ target: r.target_level, stock: r.stock, onOrder: r.on_order, packSize: r.pack_size });
    const packs = order_quantity / r.pack_size;
    let group = review.suppliers.at(-1);
    if (group?.supplier !== r.supplier) {
      group = { supplier: r.supplier, delivery_days: r.delivery_days, min_order: r.min_order, total: 0, below_min_order: false, lines: [] };
      review.suppliers.push(group);
    }
    const line_total = cents(packs * r.pack_price);
    group.lines.push({ ...brief, stock: r.stock, on_order: r.on_order, reorder_level: r.reorder_level, target_level: r.target_level, order_quantity, packs, pack_size: r.pack_size, pack_price: r.pack_price, line_total });
    group.total = cents(group.total + line_total);
    group.below_min_order = group.total < group.min_order;
  }
  return review;
}

// ---- The dashboard -----------------------------------------------------------------------

export type Dashboard = {
  products: number; low: number; out: number; not_counted: number; orders_waiting: number; orders_on_the_way: number;
  lowest: Array<Brief & { stock: number; reorder_level: number }>;
};
export type StockValue = { total: number; without_price: number; top: Array<Brief & { stock: number; value: number }> };

export async function dashboard(q: Query, orgId: string): Promise<Dashboard> {
  const [counts] = await q<Omit<Dashboard, "lowest" | "orders_waiting" | "orders_on_the_way">>(
    `select count(*)::int as products, count(*) filter (where status in ('low', 'out'))::int as low, count(*) filter (where status = 'out')::int as out,
            count(*) filter (where status = 'not_counted')::int as not_counted from (${STOCK}) s`, [orgId]);
  // On the way: approved, with something still to be received.
  const [orders] = await q<{ orders_waiting: number; orders_on_the_way: number }>(
    `select count(*) filter (where status = 'waiting')::int as orders_waiting,
            count(*) filter (where status = 'approved' and exists (
              select 1 from purchase_order_lines l where l.org_id = o.org_id and l.order_number = o.order_number
                 and l.quantity > coalesce((select sum(change) from stock_movements m
                                             where m.org_id = l.org_id and m.order_number = l.order_number and m.product_code = l.product_code), 0)))::int as orders_on_the_way
       from purchase_orders o where org_id = $1`, [orgId]);
  const lowest = await q<Dashboard["lowest"][number]>(
    `select code, name, unit, stock, reorder_level from (${STOCK}) s where status in ('low', 'out')
      order by stock / greatest(reorder_level, 1), code limit 5`, [orgId]);
  return { ...counts!, ...orders!, lowest };
}

/** For managers only (the tool checks): stock at today's price from the preferred supplier. */
export async function stockValue(q: Query, orgId: string): Promise<StockValue> {
  const VALUED = `select s.code, s.name, s.unit, s.stock, round((s.stock::numeric * ps.pack_price / ps.pack_size), 2) as value
    from (${STOCK}) s left join product_suppliers ps on ps.org_id = $1 and ps.product_code = s.code and ps.preferred where s.stock > 0`;
  const [sum] = await q<{ total: number; without_price: number }>(
    `select coalesce(sum(value), 0)::float8 as total, count(*) filter (where value is null)::int as without_price from (${VALUED}) v`, [orgId]);
  const top = await q<StockValue["top"][number]>(`select code, name, unit, stock, value::float8 as value from (${VALUED}) v where value is not null order by v.value desc, code limit 5`, [orgId]);
  return { ...sum!, top };
}
