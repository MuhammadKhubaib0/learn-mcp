// The ten business questions answer_business_question can answer, each one a
// fixed SQL query written and reviewed here. The model only picks a question
// from the list and may pass a date range and a row limit. It never sends SQL.
//
// Plan (why it looks like this):
// 1. Every query starts from the caller's company: `org_id = $1`, with the
//    company taken from the verified token (tenantOf, src/tenant.ts), never from the model.
//    Every join also matches on org_id, the same way the foreign keys do.
// 2. Values go in as parameters ($1 to $4), never pasted into the SQL text, so
//    a date or a limit can't turn into SQL.
// 3. Money is summed from order_items.unit_price_cents, the price actually paid
//    (the copy on purpose), never from today's list price.
// 4. Postgres hands back bigints and dates as text on purpose: dates as
//    'YYYY-MM-DD' (pg would otherwise make a JavaScript Date at local midnight,
//    which can show the day before), and money sums as exact cents. Each
//    *_cents column is then given a *_rupees twin for people.
// 5. Questions with a ranking take a limit. We fetch limit + 1 rows to know
//    whether more exist, and say so (truncated), so answers stay small.

import type { Query } from "./db";

export const QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "repeat_customers",
  "inactive_customers",
  "products_not_sold",
  "price_changes",
] as const;
export type Question = (typeof QUESTIONS)[number];

export interface QuestionArgs {
  orgId: string;
  from: string | null; // 'YYYY-MM-DD', inclusive, or null for "from the start"
  to: string | null; // 'YYYY-MM-DD', inclusive, or null for "up to the end"
  limit: number;
}

interface QuestionSpec {
  title: string;
  usesLimit: boolean;
  sql: string;
}

// The date filter every sales question shares. $2 and $3 may be NULL, which
// means "no bound". It is a constant, so the SQL below is still fixed text.
const IN_RANGE = `o.org_id = $1
  and ($2::date is null or o.order_date >= $2::date)
  and ($3::date is null or o.order_date <= $3::date)`;

// Orders joined to their lines, inside one company (both keys include org_id).
const SALES = `orders o
  join order_items i on i.org_id = o.org_id and i.order_id = o.order_id`;

const SPECS: Record<Question, QuestionSpec> = {
  monthly_revenue: {
    title: "Revenue and orders per month",
    usesLimit: false,
    sql: `
      select to_char(date_trunc('month', o.order_date), 'YYYY-MM')      as month,
             count(distinct o.order_id)::int                             as orders,
             sum(i.quantity * i.unit_price_cents)::text                  as revenue_cents
      from ${SALES}
      where ${IN_RANGE}
      group by 1
      order by 1`,
  },
  top_products: {
    title: "Best-selling products by revenue",
    usesLimit: true,
    sql: `
      select p.product_id, p.name as product, c.name as category,
             sum(i.quantity)::int                         as units_sold,
             sum(i.quantity * i.unit_price_cents)::text   as revenue_cents
      from ${SALES}
      join products p   on p.org_id = i.org_id and p.product_id = i.product_id
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where ${IN_RANGE}
      group by p.product_id, p.name, c.name
      order by sum(i.quantity * i.unit_price_cents) desc, p.product_id
      limit $4`,
  },
  best_customers: {
    title: "Customers who spent the most",
    usesLimit: true,
    sql: `
      select cu.customer_id, cu.name as customer, cu.city,
             count(distinct o.order_id)::int              as orders,
             sum(i.quantity * i.unit_price_cents)::text   as revenue_cents
      from ${SALES}
      join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
      where ${IN_RANGE}
      group by cu.customer_id, cu.name, cu.city
      order by sum(i.quantity * i.unit_price_cents) desc, cu.customer_id
      limit $4`,
  },
  revenue_by_category: {
    title: "Revenue per product category",
    usesLimit: false,
    sql: `
      select c.name as category,
             count(distinct p.product_id)::int            as products_sold,
             sum(i.quantity)::int                         as units_sold,
             sum(i.quantity * i.unit_price_cents)::text   as revenue_cents
      from ${SALES}
      join products p   on p.org_id = i.org_id and p.product_id = i.product_id
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where ${IN_RANGE}
      group by c.name
      order by sum(i.quantity * i.unit_price_cents) desc, c.name`,
  },
  revenue_by_city: {
    title: "Revenue per customer city (each customer's current city)",
    usesLimit: false,
    sql: `
      select cu.city,
             count(distinct cu.customer_id)::int          as customers,
             count(distinct o.order_id)::int              as orders,
             sum(i.quantity * i.unit_price_cents)::text   as revenue_cents
      from ${SALES}
      join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
      where ${IN_RANGE}
      group by cu.city
      order by sum(i.quantity * i.unit_price_cents) desc, cu.city`,
  },
  average_order_value: {
    title: "Number of orders, revenue and average order value",
    usesLimit: false,
    // One total per order first, then the average of those totals.
    sql: `
      select count(*)::int                         as orders,
             coalesce(sum(total), 0)::text         as revenue_cents,
             coalesce(round(avg(total)), 0)::text  as average_order_cents
      from (
        select o.order_id, sum(i.quantity * i.unit_price_cents) as total
        from ${SALES}
        where ${IN_RANGE}
        group by o.order_id
      ) per_order`,
  },
  repeat_customers: {
    title: "Customers with two or more orders",
    usesLimit: true,
    sql: `
      select cu.customer_id, cu.name as customer, cu.city,
             count(distinct o.order_id)::int              as orders,
             min(o.order_date)::text                      as first_order_date,
             max(o.order_date)::text                      as last_order_date,
             sum(i.quantity * i.unit_price_cents)::text   as revenue_cents
      from ${SALES}
      join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
      where ${IN_RANGE}
      group by cu.customer_id, cu.name, cu.city
      having count(distinct o.order_id) >= 2
      order by count(distinct o.order_id) desc, cu.customer_id
      limit $4`,
  },
  inactive_customers: {
    title: "Customers with no orders in the period",
    usesLimit: true,
    sql: `
      select cu.customer_id, cu.name as customer, cu.city,
             (select max(o2.order_date)::text from orders o2
               where o2.org_id = cu.org_id and o2.customer_id = cu.customer_id) as last_order_date
      from customers cu
      where cu.org_id = $1
        and not exists (
          select 1 from orders o
          where o.customer_id = cu.customer_id and ${IN_RANGE})
      order by last_order_date nulls first, cu.customer_id
      limit $4`,
  },
  products_not_sold: {
    title: "Products with no sales in the period",
    usesLimit: true,
    sql: `
      select p.product_id, p.name as product, c.name as category,
             p.list_price_cents::text as list_price_cents
      from products p
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where p.org_id = $1
        and not exists (
          select 1 from ${SALES}
          where i.product_id = p.product_id and ${IN_RANGE})
      order by p.product_id
      limit $4`,
  },
  price_changes: {
    title: "Products sold at more than one price",
    usesLimit: true,
    sql: `
      select p.product_id, p.name as product,
             min(i.unit_price_cents)::text                 as lowest_price_paid_cents,
             max(i.unit_price_cents)::text                 as highest_price_paid_cents,
             p.list_price_cents::text                      as list_price_today_cents,
             count(distinct i.unit_price_cents)::int       as different_prices
      from ${SALES}
      join products p on p.org_id = i.org_id and p.product_id = i.product_id
      where ${IN_RANGE}
      group by p.product_id, p.name, p.list_price_cents
      having count(distinct i.unit_price_cents) > 1
      order by p.product_id
      limit $4`,
  },
};

export type Row = Record<string, string | number | null>;

export interface Answer {
  question: Question;
  title: string;
  period: { from: string | null; to: string | null };
  data_range: { first_order_date: string | null; last_order_date: string | null; orders: number };
  rows: Row[];
  row_count: number;
  truncated: boolean;
}

// "12345600" cents -> 123456 rupees. Cents arrive as text (exact); we refuse a
// value too big for a JavaScript number rather than return a wrong one.
export function centsToNumber(text: string): number {
  const cents = Number(text);
  if (!Number.isSafeInteger(cents)) throw new Error(`Amount out of range: ${text}`);
  return cents;
}

// Every *_cents column becomes a number, followed by its *_rupees twin.
export function withRupees(row: Record<string, unknown>): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (key.endsWith("_cents") && typeof value === "string") {
      const cents = centsToNumber(value);
      out[key] = cents;
      out[`${key.slice(0, -"_cents".length)}_rupees`] = cents / 100;
    } else {
      out[key] = value as string | number | null;
    }
  }
  return out;
}

export async function answerQuestion(query: Query, question: Question, args: QuestionArgs): Promise<Answer> {
  const spec = SPECS[question];
  const params: unknown[] = [args.orgId, args.from, args.to];
  if (spec.usesLimit) params.push(args.limit + 1);
  const rows = await query(spec.sql, params);

  const [range] = await query<{ first_order_date: string | null; last_order_date: string | null; orders: number }>(
    `select min(order_date)::text as first_order_date, max(order_date)::text as last_order_date, count(*)::int as orders
     from orders where org_id = $1`,
    [args.orgId],
  );

  const truncated = spec.usesLimit && rows.length > args.limit;
  const kept = truncated ? rows.slice(0, args.limit) : rows;
  return {
    question,
    title: spec.title,
    period: { from: args.from, to: args.to },
    data_range: range ?? { first_order_date: null, last_order_date: null, orders: 0 },
    rows: kept.map(withRupees),
    row_count: kept.length,
    truncated,
  };
}
