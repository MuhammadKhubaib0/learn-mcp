// list_orders: one page of the company's orders, newest first, with filters.
//
// Plan (why it looks like this):
// 1. Pages, not tables. A company can have thousands of orders; the model's
//    context can't hold them, and it doesn't need to. Each call returns at most
//    `limit` orders (default 20, max 50) plus a cursor for the next page and a
//    count of everything that matches, so the model can say "20 of 141".
// 2. Keyset pagination, not OFFSET. Orders are sorted by (order_date, order_id),
//    newest first, and the cursor remembers the LAST order on the page. The next
//    page asks for orders that sort after it. A new order arriving between pages
//    can't shift rows into duplicates or gaps the way "skip 20" would, and
//    Postgres reads from the index position instead of counting past skipped rows.
// 3. The cursor is opaque to the model (base64url) but not secret: it holds
//    the last order's date and ID plus a fingerprint of the filters AND of the
//    company and user it was made for (book lesson 18.12, rule 4). A cursor
//    reused with different filters, by another person, or in another company
//    is refused, and the caller starts again at page one: a page never mixes
//    two questions, and one person's place in a list never travels to someone
//    else. Someone who edits a cursor only moves around inside their OWN
//    company's orders: the company still comes from the token and every query
//    filters on it. The version (v: 2) changed when the company and user were
//    added, so older cursors are refused rather than half-trusted.
// 4. Same SQL rules as the other tools: fixed text, values as $n parameters,
//    company first in every WHERE and every join, dates as text, money as exact
//    cents with a rupees twin, totals from the price actually paid.
// 5. A customer or product filter that matches nothing returns an empty page,
//    whether the ID doesn't exist or belongs to another company: the answer
//    can't reveal that someone else's ID exists (book lesson 19.10).

import type { Query } from "./db";
import type { HasTenant } from "./tenant";
import { InputError } from "./errors";
import { centsToNumber } from "./questions";

export const LIST_DEFAULT_LIMIT = 20;
export const LIST_MAX_LIMIT = 50;

export interface OrderFilters {
  from: string | null; // 'YYYY-MM-DD', inclusive
  to: string | null;
  customerId: string | null; // 'C001'
  productId: string | null; // 'P001'
}

export interface OrderRow {
  order_id: string;
  order_date: string;
  customer_id: string;
  customer: string;
  city: string;
  lines: number;
  units: number;
  total_cents: number;
  total_rupees: number;
}

export interface OrderPage {
  orders: OrderRow[];
  page: {
    returned: number;
    total_matching: number; // every order matching the filters, on all pages
    has_more: boolean;
    next_cursor: string | null;
  };
  filters: { from: string | null; to: string | null; customer_id: string | null; product_id: string | null };
  data_range: { first_order_date: string | null; last_order_date: string | null; orders: number };
}

interface Cursor {
  v: 2;
  d: string; // last order's date
  o: string; // last order's ID
  f: string; // fingerprint of the company, user and filters it was made for
}

// Short fingerprint of who the list is for and what it asks. Not a secret: it
// only detects a cursor reused with different filters, by another user or in
// another company. The data is safe either way (the company comes from the
// token); this keeps one person's place in a list their own.
async function fingerprint(tenant: HasTenant, filters: OrderFilters): Promise<string> {
  const text = JSON.stringify([tenant.orgId, tenant.userId, filters.from, filters.to, filters.customerId, filters.productId]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest).slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function encodeCursor(cursor: Cursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cursor));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

const BAD_CURSOR = "cursor isn't one list_orders gave out. Leave cursor out to start from the newest order.";

function decodeCursor(text: string): Cursor {
  let parsed: unknown;
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
  } catch {
    throw new InputError(BAD_CURSOR);
  }
  const c = parsed as Partial<Cursor> | null;
  // Check every field, so nothing unexpected reaches the SQL parameters.
  if (
    !c || c.v !== 2 ||
    typeof c.d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(c.d) ||
    typeof c.o !== "string" || !/^[A-Z]{2}-\d{4,9}$/.test(c.o) ||
    typeof c.f !== "string" || !/^[0-9a-f]{12}$/.test(c.f)
  ) {
    throw new InputError(BAD_CURSOR);
  }
  return c as Cursor;
}

// The orders that match the filters, inside one company. $1 is the company;
// NULL in $2 to $5 means "no filter". A constant, so the SQL stays fixed text.
const MATCHING = `
  select o.org_id, o.order_id, o.order_date, o.customer_id
  from orders o
  where o.org_id = $1
    and ($2::date is null or o.order_date >= $2::date)
    and ($3::date is null or o.order_date <= $3::date)
    and ($4::text is null or o.customer_id = $4::text)
    and ($5::text is null or exists (
          select 1 from order_items f
          where f.org_id = o.org_id and f.order_id = o.order_id and f.product_id = $5::text))`;

// One page: orders that sort after the cursor ($6, $7; NULL on the first page),
// newest first, limit + 1 rows to learn whether another page exists. Each order
// is summed from its own lines, at the prices actually paid.
const PAGE_SQL = `
  with matching as (${MATCHING})
  select m.order_id, m.order_date::text as order_date, m.customer_id,
         cu.name as customer, cu.city,
         count(*)::int                                as lines,
         sum(i.quantity)::int                         as units,
         sum(i.quantity * i.unit_price_cents)::text   as total_cents
  from matching m
  join customers cu   on cu.org_id = m.org_id and cu.customer_id = m.customer_id
  join order_items i  on i.org_id = m.org_id and i.order_id = m.order_id
  where m.org_id = $1
    and ($6::date is null or (m.order_date, m.order_id) < ($6::date, $7::text))
  group by m.order_id, m.order_date, m.customer_id, cu.name, cu.city
  order by m.order_date desc, m.order_id desc
  limit $8`;

const COUNT_SQL = `select count(*)::int as n from (${MATCHING}) matching`;

export async function listOrders(
  query: Query,
  tenant: HasTenant,
  filters: OrderFilters,
  limit: number,
  cursorText: string | null,
): Promise<OrderPage> {
  const { orgId } = tenant;
  const print = await fingerprint(tenant, filters);
  let after: Cursor | null = null;
  if (cursorText) {
    after = decodeCursor(cursorText);
    if (after.f !== print) {
      throw new InputError(
        "This cursor was made for a different list: other filters, or another person or company. Use the same from, to, customer_id and product_id as the page it came from, or leave cursor out to start again from page one.",
      );
    }
  }

  const base = [orgId, filters.from, filters.to, filters.customerId, filters.productId];
  const rows = await query<Record<string, unknown>>(PAGE_SQL, [...base, after?.d ?? null, after?.o ?? null, limit + 1]);
  const [count] = await query<{ n: number }>(COUNT_SQL, base);
  const totalMatching = count?.n ?? 0;
  const [range] = await query<{ first_order_date: string | null; last_order_date: string | null; orders: number }>(
    `select min(order_date)::text as first_order_date, max(order_date)::text as last_order_date, count(*)::int as orders
     from orders where org_id = $1`,
    [orgId],
  );

  const hasMore = rows.length > limit;
  const kept = hasMore ? rows.slice(0, limit) : rows;
  const orders: OrderRow[] = kept.map((r) => {
    const cents = centsToNumber(r.total_cents as string);
    return {
      order_id: r.order_id as string,
      order_date: r.order_date as string,
      customer_id: r.customer_id as string,
      customer: r.customer as string,
      city: r.city as string,
      lines: r.lines as number,
      units: r.units as number,
      total_cents: cents,
      total_rupees: cents / 100,
    };
  });
  const last = orders.at(-1);

  return {
    orders,
    page: {
      returned: orders.length,
      total_matching: totalMatching,
      has_more: hasMore,
      next_cursor: hasMore && last ? encodeCursor({ v: 2, d: last.order_date, o: last.order_id, f: print }) : null,
    },
    filters: { from: filters.from, to: filters.to, customer_id: filters.customerId, product_id: filters.productId },
    data_range: range ?? { first_order_date: null, last_order_date: null, orders: 0 },
  };
}
