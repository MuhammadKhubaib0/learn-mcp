// create_order: records one new order and its lines, all or nothing.
//
// Plan (why it looks like this):
// 1. One transaction (forTenant "write"). The order and every line are written
//    together; any problem (an unknown product, a broken rule, a lost
//    connection) rolls back everything, so an order is never left without its
//    lines or with half of them.
// 2. The price is COPIED from products.list_price_cents into
//    order_items.unit_price_cents at the moment of the order, inside the same
//    INSERT, as step 05 designed: a later price change never rewrites what this
//    customer was charged.
// 3. One company at a time takes the next order number. A transaction-level
//    advisory lock for this company (pg_advisory_xact_lock, which works through
//    Hyperdrive; the session kind doesn't) makes two simultaneous creates for
//    the same company wait in line, so they can't both pick SO-0142. Other
//    companies don't wait. The lock ends with the transaction.
// 4. Idempotency. If the caller sends idempotency_key and an order with that key
//    already exists in this company, we return that order (replayed: true)
//    instead of creating a second one, provided it is the same request. The
//    same key with a different customer, lines or date is refused: the key
//    names one order. The lock in (3) also covers two retries arriving at once.
// 5. Validation in two layers. The tool's input schema refuses bad shapes
//    before anything runs (IDs, quantities, duplicate lines, dates). Here we
//    check what only the database knows: does this company have that customer
//    and those products? Every problem becomes an InputError with what to do
//    next; nothing is saved.
// 6. "Not found" is identical whether the ID doesn't exist or belongs to
//    another company (book lesson 19.10): every lookup is filtered on the
//    caller's company, so the code can't even tell the two apart.
// 7. created_by is the signed-in user from the verified token, never input.
// 8. Step 15: a NEW order writes its events (order.created, and maybe
//    sales.threshold_reached) to the outbox in this same transaction, so a
//    rolled-back order never sends one. A replayed order writes none. The
//    caller publishes the returned event IDs after the commit.

import type { Query } from "./db";
import { InputError } from "./errors";
import { type EventSettingsCache, recordOrderEvents } from "./outbox";
import { centsToNumber } from "./questions";

export interface OrderLineInput {
  product_id: string;
  quantity: number;
}

export interface CreateOrderInput {
  orgId: string;
  userId: string;
  customerId: string;
  items: OrderLineInput[];
  orderDate: string | null; // 'YYYY-MM-DD'; null = today (UTC)
  idempotencyKey: string | null;
  requestId: string; // step 15: carried on the order's events (the tenant envelope)
  /** Step 15: shared by every order in one transaction (an import batch), so the threshold is read once. */
  eventSettings?: EventSettingsCache;
}

export interface CreatedOrder {
  order: {
    order_id: string;
    order_date: string;
    customer_id: string;
    customer: string;
    city: string;
    created_by: string | null;
    idempotency_key: string | null;
    lines: Array<{
      product_id: string;
      product: string;
      quantity: number;
      unit_price_cents: number;
      unit_price_rupees: number;
      line_total_cents: number;
      line_total_rupees: number;
    }>;
    total_cents: number;
    total_rupees: number;
  };
  replayed: boolean;
  /** Step 15: the outbox events this call wrote (none for a replay). Not part of any tool's output. */
  eventIds: string[];
}

// Today's date in UTC, worked out here rather than with CURRENT_DATE in SQL, so
// the same request always means the same date wherever it runs.
export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

// Reads one order back with its lines, as stored: the prices are the copies.
async function loadOrder(query: Query, orgId: string, orderId: string): Promise<CreatedOrder["order"]> {
  const [head] = await query<{
    order_id: string; order_date: string; customer_id: string; customer: string; city: string;
    created_by: string | null; idempotency_key: string | null;
  }>(
    `select o.order_id, o.order_date::text as order_date, o.customer_id, cu.name as customer, cu.city,
            o.created_by, o.idempotency_key
     from orders o
     join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
     where o.org_id = $1 and o.order_id = $2`,
    [orgId, orderId],
  );
  if (!head) throw new Error(`order ${orderId} vanished inside its own transaction`);
  const rows = await query<{ product_id: string; product: string; quantity: number; unit_price_cents: string }>(
    `select i.product_id, p.name as product, i.quantity, i.unit_price_cents::text as unit_price_cents
     from order_items i
     join products p on p.org_id = i.org_id and p.product_id = i.product_id
     where i.org_id = $1 and i.order_id = $2
     order by i.product_id`,
    [orgId, orderId],
  );
  const lines = rows.map((r) => {
    const unit = centsToNumber(r.unit_price_cents);
    const total = unit * r.quantity;
    if (!Number.isSafeInteger(total)) throw new Error(`Amount out of range on ${orderId}`);
    return {
      product_id: r.product_id,
      product: r.product,
      quantity: r.quantity,
      unit_price_cents: unit,
      unit_price_rupees: unit / 100,
      line_total_cents: total,
      line_total_rupees: total / 100,
    };
  });
  const totalCents = lines.reduce((sum, l) => sum + l.line_total_cents, 0);
  return { ...head, lines, total_cents: totalCents, total_rupees: totalCents / 100 };
}

// "Same request" for a retry: same customer, same lines, and the same date if
// the caller named one (a retry without a date may land the next day in UTC).
function sameRequest(existing: CreatedOrder["order"], input: CreateOrderInput): boolean {
  if (existing.customer_id !== input.customerId) return false;
  if (input.orderDate && existing.order_date !== input.orderDate) return false;
  const want = [...input.items].sort((a, b) => a.product_id.localeCompare(b.product_id));
  return existing.lines.length === want.length &&
    existing.lines.every((l, i) => l.product_id === want[i]!.product_id && l.quantity === want[i]!.quantity);
}

export async function createOrder(query: Query, input: CreateOrderInput): Promise<CreatedOrder> {
  const { orgId } = input;

  // (3) One create at a time for THIS company, until COMMIT or ROLLBACK.
  await query("select pg_advisory_xact_lock(hashtext('stockroom:create_order:' || $1))", [orgId]);

  // (4) A retry with a key we've already seen returns the first order.
  if (input.idempotencyKey) {
    const [seen] = await query<{ order_id: string }>(
      "select order_id from orders where org_id = $1 and idempotency_key = $2",
      [orgId, input.idempotencyKey],
    );
    if (seen) {
      const existing = await loadOrder(query, orgId, seen.order_id);
      if (!sameRequest(existing, input)) {
        throw new InputError(
          `idempotency_key ${input.idempotencyKey} was already used for order ${seen.order_id}, with a different customer, lines or date. Use a new key for a new order. Nothing was saved.`,
        );
      }
      return { order: existing, replayed: true, eventIds: [] };
    }
  }

  // (5, 6) What only the database knows: this company's customer and products.
  const [customer] = await query<{ customer_id: string }>(
    "select customer_id from customers where org_id = $1 and customer_id = $2",
    [orgId, input.customerId],
  );
  if (!customer) {
    throw new InputError(
      `No customer ${input.customerId} in your company. Find customer IDs with list_orders or answer_business_question (best_customers). Nothing was saved.`,
    );
  }
  const productIds = input.items.map((i) => i.product_id);
  const found = await query<{ product_id: string }>(
    "select product_id from products where org_id = $1 and product_id = any($2::text[])",
    [orgId, productIds],
  );
  const known = new Set(found.map((p) => p.product_id));
  const unknown = productIds.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new InputError(
      `No product ${unknown.join(", ")} in your company. Find product IDs with get_sales_summary (group_by product) or answer_business_question (top_products). Nothing was saved.`,
    );
  }

  // The next order number in this company: the largest SO number + 1, compared
  // as a number (text would put SO-10000 before SO-9999). Safe because of (3).
  const [next] = await query<{ order_id: string }>(
    `select 'SO-' || lpad((coalesce(max(substring(order_id from 4)::int), 0) + 1)::text, 4, '0') as order_id
     from orders where org_id = $1`,
    [orgId],
  );
  const orderId = next!.order_id;
  const orderDate = input.orderDate ?? todayUtc();

  await query(
    `insert into orders (org_id, order_id, customer_id, order_date, created_by, idempotency_key)
     values ($1, $2, $3, $4::date, $5, $6)`,
    [orgId, orderId, input.customerId, orderDate, input.userId, input.idempotencyKey],
  );
  // (2) Every line in ONE statement, its price copied from the product row in
  // the same statement: the price is the one in force at this moment.
  await query(
    `insert into order_items (org_id, order_id, product_id, quantity, unit_price_cents)
     select $1, $2, p.product_id, x.quantity, p.list_price_cents
     from unnest($3::text[], $4::int[]) as x(product_id, quantity)
     join products p on p.org_id = $1 and p.product_id = x.product_id`,
    [orgId, orderId, productIds, input.items.map((i) => i.quantity)],
  );

  const order = await loadOrder(query, orgId, orderId);
  // (8) Same transaction: the events exist exactly when the order does.
  const eventIds = await recordOrderEvents(query, { orgId, userId: input.userId, requestId: input.requestId }, {
    order_id: order.order_id, order_date: order.order_date, customer: order.customer, total_cents: order.total_cents,
  }, input.eventSettings);
  return { order, replayed: false, eventIds };
}
