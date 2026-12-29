// Purchase orders. An order's supplier, note and lines never change once it is
// made (the database role has no right to), so the only thing left to decide is
// its status: waiting, then approved or cancelled.

import type { HasTenant, Role } from "./tenant";
import type { Query } from "./db";
import { localTime } from "./dates";
import { InputError } from "./errors";
import { findProduct, findSupplier, goodNote } from "./matching";
import { type Plan, mustBeUnchanged, oneAtATime } from "./plans";
import { money, readSettings } from "./settings";

export const MAX_ORDER_LINES = 30;
export const ORDERS_PAGE = 20;

/** 7 -> "PO-0007" */
export const orderLabel = (n: number) => `PO-${String(n).padStart(4, "0")}`;
export const orderNumber = (label: string) => Number(label.slice(3));

export type OrderStatus = "waiting" | "approved" | "cancelled";
export type OrderLine = {
  code: string; name: string; unit: string; quantity: number; packs: number; pack_size: number; pack_price: number; line_total: number; received: number;
};
export type Order = {
  number: string; supplier: string; status: OrderStatus; note: string | null; currency: string; total: number; min_order: number; below_min_order: boolean;
  /** Times are on the company's clock (dates.ts). */
  created_by: string; created_at: string; decided_by: string | null; decided_at: string | null; lines: OrderLine[];
};

const AT = (column: string) => `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const cents = (n: number) => Math.round(n * 100) / 100;

export async function readOrder(q: Query, orgId: string, number: number): Promise<Order> {
  const [o] = await q<Omit<Order, "number" | "currency" | "total" | "below_min_order" | "lines">>(
    `select s.name as supplier, o.status, o.note, s.min_order::float8 as min_order, o.created_by, ${AT("o.created_at")} as created_at, o.decided_by, ${AT("o.decided_at")} as decided_at
       from purchase_orders o join suppliers s using (org_id, supplier_id) where o.org_id = $1 and o.order_number = $2`, [orgId, number]);
  if (!o) throw new InputError(`There is no purchase order ${orderLabel(number)}. See list_purchase_orders. Nothing was changed.`);
  const lines = await q<OrderLine>(
    `select l.product_code as code, p.name, p.unit, l.quantity, l.quantity / l.pack_size as packs, l.pack_size, l.pack_price::float8 as pack_price,
            (l.quantity / l.pack_size * l.pack_price)::float8 as line_total,
            coalesce((select sum(m.change) from stock_movements m where m.org_id = l.org_id and m.order_number = l.order_number and m.product_code = l.product_code), 0)::float8 as received
       from purchase_order_lines l join products p on p.org_id = l.org_id and p.code = l.product_code
      where l.org_id = $1 and l.order_number = $2 order by l.product_code`, [orgId, number]);
  const total = cents(lines.reduce((sum, l) => sum + l.line_total, 0));
  const { currency, time_zone } = await readSettings(q, orgId);
  const created_at = localTime(o.created_at, time_zone);
  const decided_at = o.decided_at && localTime(o.decided_at, time_zone);
  return { number: orderLabel(number), ...o, created_at, decided_at, currency, total, below_min_order: total < o.min_order, lines };
}

export type OrderSummary = { number: string; supplier: string; status: OrderStatus; products: number; total: number; fully_received: boolean; created_by: string; created_at: string };

/** One page, newest first. */
export async function listOrders(q: Query, orgId: string, status: OrderStatus | undefined, before: number | undefined) {
  const rows = await q<Omit<OrderSummary, "number"> & { order_number: number }>(
    `select o.order_number, s.name as supplier, o.status, count(*)::int as products, sum(l.quantity / l.pack_size * l.pack_price)::float8 as total,
            bool_and(coalesce(m.received, 0) >= l.quantity) as fully_received, o.created_by, ${AT("o.created_at")} as created_at
       from purchase_orders o
       join suppliers s on s.org_id = o.org_id and s.supplier_id = o.supplier_id
       join purchase_order_lines l on l.org_id = o.org_id and l.order_number = o.order_number
       left join lateral (select sum(change) as received from stock_movements m
                           where m.org_id = l.org_id and m.order_number = l.order_number and m.product_code = l.product_code) m on true
      where o.org_id = $1 and ($2::text is null or o.status = $2) and ($3::int is null or o.order_number < $3)
      group by o.org_id, o.order_number, s.name order by o.order_number desc limit $4`, [orgId, status ?? null, before ?? null, ORDERS_PAGE + 1]);
  const { currency, time_zone } = await readSettings(q, orgId);
  const orders = rows.slice(0, ORDERS_PAGE).map(({ order_number, ...o }): OrderSummary => ({ number: orderLabel(order_number), ...o, created_at: localTime(o.created_at, time_zone) }));
  return { orders, next_cursor: rows.length > ORDERS_PAGE ? orders.at(-1)!.number : null, currency };
}

export type OrderInput = { supplier: string; lines: Array<{ product: string; quantity: number }>; note?: string; idempotency_key: string };

export async function createOrder(q: Query, t: HasTenant, input: OrderInput): Promise<{ kind: "saved" | "repeat"; order: Order }> {
  await oneAtATime(q, t.orgId, "orders"); // for the next number, and so that a repeat sees the first one
  const supplier = await findSupplier(q, t.orgId, input.supplier);
  const note = goodNote(input.note ?? "");
  const lines: Array<{ code: string; quantity: number; pack_size: number; pack_price: string }> = [];
  for (const l of input.lines) {
    const p = await findProduct(q, t.orgId, l.product);
    if (lines.some((x) => x.code === p.code)) throw new InputError(`${p.code} ${p.name} is on the order twice. Put it on one line with the full quantity. Nothing was saved.`);
    const [price] = await q<{ pack_size: number; pack_price: string }>("select pack_size, pack_price::text as pack_price from product_suppliers where org_id = $1 and product_code = $2 and supplier_id = $3", [t.orgId, p.code, supplier.supplier_id]);
    if (!price) throw new InputError(`${supplier.name} has no price here for ${p.code} ${p.name}. A manager can add it with save_supplier_price. Nothing was saved.`);
    if (l.quantity % price.pack_size !== 0) {
      const down = Math.floor(l.quantity / price.pack_size) * price.pack_size;
      throw new InputError(`${supplier.name} sells ${p.name} in packs of ${price.pack_size} ${p.unit}, so ${l.quantity} isn't possible. Ask the user: ${down > 0 ? `${down} or ` : ""}${down + price.pack_size}? Nothing was saved.`);
    }
    lines.push({ code: p.code, quantity: l.quantity, ...price });
  }

  const [first] = await q<{ order_number: number; supplier_id: string; note: string | null }>("select order_number, supplier_id::text, note from purchase_orders where org_id = $1 and idempotency_key = $2", [t.orgId, input.idempotency_key]);
  if (first) {
    const order = await readOrder(q, t.orgId, first.order_number);
    const flat = (xs: Array<{ code: string; quantity: number }>) => xs.map((x) => `${x.code}:${x.quantity}`).sort().join();
    if (first.supplier_id !== supplier.supplier_id || first.note !== note || flat(order.lines) !== flat(lines)) {
      throw new InputError("This idempotency_key was already used for a different order, so nothing was saved. Use a new key for each new order.");
    }
    return { kind: "repeat", order };
  }

  const [made] = await q<{ order_number: number }>(
    `insert into purchase_orders (org_id, order_number, supplier_id, note, idempotency_key, created_by)
     select $1, coalesce(max(order_number), 0) + 1, $2, $3, $4, $5 from purchase_orders where org_id = $1 returning order_number`,
    [t.orgId, supplier.supplier_id, note, input.idempotency_key, t.userId]);
  for (const l of lines) {
    await q("insert into purchase_order_lines (org_id, order_number, product_code, quantity, pack_size, pack_price) values ($1, $2, $3, $4, $5, $6)",
      [t.orgId, made!.order_number, l.code, l.quantity, l.pack_size, l.pack_price]);
  }
  return { kind: "saved", order: await readOrder(q, t.orgId, made!.order_number) };
}

const lineText = (l: OrderLine, currency: string) => `${l.quantity} ${l.unit} of ${l.code} ${l.name} (${l.packs} × pack of ${l.pack_size}) for ${money(l.line_total, currency)}`;

/** The order as text for the supplier. The app sends nothing: the manager passes it on. */
export function orderText(o: Order, company: string): string {
  return [`Purchase order ${o.number} from ${company}`, `To: ${o.supplier}`, ...o.lines.map((l) => `- ${lineText(l, o.currency)}`), `Total: ${money(o.total, o.currency)}`, ...(o.note ? [`Note: ${o.note}`] : [])].join("\n");
}

/** Staff may cancel only their own orders, and only while they wait. */
export class NotYours extends Error {}

/** Approving or cancelling. The plan shows the whole order, so the yes is for exactly that order. */
export async function planDecision(q: Query, t: HasTenant & { role: Role }, number: number, decision: "approved" | "cancelled"): Promise<Plan<Order>> {
  const o = await readOrder(q, t.orgId, number);
  if (decision === "cancelled" && t.role !== "admin" && (o.status === "approved" || o.created_by !== t.userId)) throw new NotYours();
  if (o.status === "cancelled") throw new InputError(`${o.number} was already cancelled${decision === "approved" ? ", so it can't be approved. Make a new order instead" : ""}. Nothing was changed.`);
  if (decision === "approved" && o.status === "approved") throw new InputError(`${o.number} was already approved. Nothing was changed.`);
  const received = o.lines.some((l) => l.received > 0) ? " Goods already received stay in stock." : "";
  return {
    kind: "change",
    summary: `${decision === "approved" ? "Approve" : "Cancel"} ${o.number} to ${o.supplier}: ${o.lines.map((l) => lineText(l, o.currency)).join("; ")}. Total ${money(o.total, o.currency)}.${o.note ? ` Its note, typed by the person who made it: "${o.note}".` : ""}`
      + (decision === "approved" ? `${o.below_min_order ? ` This is below the supplier's smallest order of ${money(o.min_order, o.currency)}.` : ""} Nothing is sent to the supplier.` : `${received} The supplier isn't told.`),
    shown: JSON.stringify(o),
    data: o,
  };
}

export async function decide(q: Query, t: HasTenant & { role: Role }, number: number, decision: "approved" | "cancelled", shown: string): Promise<Order> {
  await q("select 1 from purchase_orders where org_id = $1 and order_number = $2 for update", [t.orgId, number]);
  const plan = await planDecision(q, t, number, decision);
  mustBeUnchanged(plan, shown);
  await q("update purchase_orders set status = $3, decided_by = $4, decided_at = now() where org_id = $1 and order_number = $2", [t.orgId, number, decision, t.userId]);
  return readOrder(q, t.orgId, number);
}
