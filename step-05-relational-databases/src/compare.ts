// compare_designs: the same question asked of the old flat spreadsheet
// (staging.flat_sales) and of the normalized tables, side by side, with the
// differences and the anomalies that cause them.
//
// Plan (why it looks like this):
// 1. Each comparison is three FIXED queries: one on the flat table, one on the
//    normalized tables, and one that finds the flat table's anomalies behind
//    the differences. All three take only the company ($1).
// 2. Both answers come back in one shape, { key, value }, so the differences can
//    be computed here the same way for every question: a key on one side only,
//    or a key whose values disagree.
// 3. The flat query answers the way someone would with the spreadsheet as it
//    is: it can only add up cells that hold ONE price, so rows that cram several
//    products into a cell (the 1NF break) drop out of its totals. That gap is
//    the point, not a bug.
// 4. Lists are capped (MAX_ITEMS), so one call can never return the whole table.

import type { ReadQuery } from "./db";
import { centsToNumber } from "./questions";

export const COMPARISONS = [
  "monthly_revenue",
  "revenue_by_category",
  "customer_count",
  "customer_cities",
  "product_categories",
] as const;
export type Comparison = (typeof COMPARISONS)[number];

const MAX_ITEMS = 25;

interface ComparisonSpec {
  title: string;
  money: boolean; // values are cents, shown in rupees too
  flatSql: string; // returns key, value
  normalizedSql: string; // returns key, value
  anomaliesSql: string; // returns one column: anomaly (a sentence)
  why: string; // the normal form that removes the difference
}

// A flat row's price and quantity can be multiplied only when each cell holds
// one value. Same rounding as migration 0003, so the totals are comparable.
const SINGLE_VALUE = `unit_price !~ ',' and quantity !~ ','`;
const FLAT_CENTS = `round(unit_price::numeric * 100)::bigint * quantity::int`;

const MULTI_VALUE_ROWS = `
  select 'Row ' || row_no || ' (order ' || order_id || ') puts several products in one cell ("'
         || product_name || '"), so its prices ' || unit_price || ' cannot be added up.' as anomaly
  from staging.flat_sales
  where org_id = $1 and (unit_price ~ ',' or quantity ~ ',')
  order by row_no`;

const SPECS: Record<Comparison, ComparisonSpec> = {
  monthly_revenue: {
    title: "Revenue per month",
    money: true,
    flatSql: `
      select to_char(date_trunc('month', order_date), 'YYYY-MM') as key, sum(${FLAT_CENTS})::text as value
      from staging.flat_sales
      where org_id = $1 and ${SINGLE_VALUE}
      group by 1 order by 1`,
    normalizedSql: `
      select to_char(date_trunc('month', o.order_date), 'YYYY-MM') as key,
             sum(i.quantity * i.unit_price_cents)::text as value
      from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
      where o.org_id = $1
      group by 1 order by 1`,
    anomaliesSql: MULTI_VALUE_ROWS,
    why: "First normal form: the normalized tables have one product per row, so every sale is counted.",
  },
  revenue_by_category: {
    title: "Revenue per category",
    money: true,
    flatSql: `
      select category as key, sum(${FLAT_CENTS})::text as value
      from staging.flat_sales
      where org_id = $1 and ${SINGLE_VALUE}
      group by 1 order by 1`,
    normalizedSql: `
      select c.name as key, sum(i.quantity * i.unit_price_cents)::text as value
      from order_items i
      join products p   on p.org_id = i.org_id and p.product_id = i.product_id
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where i.org_id = $1
      group by 1 order by 1`,
    anomaliesSql: `
      select anomaly from (
        select 0 as sort, product_name || ' is filed under ' || count(distinct category) || ' categories: '
               || string_agg(distinct category, ', ') || '.' as anomaly
        from staging.flat_sales
        where org_id = $1 and product_name !~ ','
        group by product_name
        having count(distinct category) > 1
        union all
        select 1, anomaly from (${MULTI_VALUE_ROWS}) m
      ) a order by sort, anomaly`,
    why: "Third normal form: a category is stored once, in categories, and each product points at it, so it can't be spelled two ways.",
  },
  customer_count: {
    title: "How many customers",
    money: false,
    flatSql: `
      select 'customers' as key, count(distinct customer_name)::text as value
      from staging.flat_sales where org_id = $1`,
    normalizedSql: `
      select 'customers' as key, count(*)::text as value
      from customers where org_id = $1`,
    anomaliesSql: `
      select customer_email || ' is written with ' || count(distinct customer_name) || ' names: '
             || string_agg(distinct customer_name, ', ') || '.' as anomaly
      from staging.flat_sales
      where org_id = $1
      group by customer_email
      having count(distinct customer_name) > 1
      order by 1`,
    why: "Third normal form: a customer's name is stored once, in customers, so one customer can't be counted twice.",
  },
  customer_cities: {
    title: "Each customer's city",
    money: false,
    flatSql: `
      select customer_email as key, string_agg(distinct customer_city, ', ' order by customer_city) as value
      from staging.flat_sales where org_id = $1
      group by 1 order by 1`,
    normalizedSql: `
      select email as key, city as value
      from customers where org_id = $1
      order by 1`,
    anomaliesSql: `
      select anomaly from (
        select 0 as sort, customer_email || ' has ' || count(distinct customer_city) || ' cities across '
               || count(*) || ' rows: ' || string_agg(distinct customer_city, ', ') || '.' as anomaly
        from staging.flat_sales where org_id = $1
        group by customer_email having count(distinct customer_city) > 1
        union all
        select 1, 'Order ' || order_id || ' disagrees with itself: its lines say '
               || string_agg(customer_city, ', ' order by row_no) || '.'
        from staging.flat_sales where org_id = $1
        group by order_id having count(distinct customer_city) > 1
      ) a order by sort, anomaly`,
    why: "Third normal form: the city is a fact about the customer, stored once in customers, so changing it is one row, not dozens.",
  },
  product_categories: {
    title: "Each product's category",
    money: false,
    flatSql: `
      select product_name as key, string_agg(distinct category, ', ' order by category) as value
      from staging.flat_sales
      where org_id = $1 and product_name !~ ','
      group by 1 order by 1`,
    normalizedSql: `
      select p.name as key, c.name as value
      from products p join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where p.org_id = $1
      order by 1`,
    anomaliesSql: `
      select product_name || ' is filed under ' || string_agg(distinct category, ' and ') || '.' as anomaly
      from staging.flat_sales
      where org_id = $1 and product_name !~ ','
      group by product_name having count(distinct category) > 1
      order by 1`,
    why: "Third normal form: categories live in their own table, so a product has exactly one category.",
  },
};

export interface Side {
  rows: Array<{ key: string; value: string | number; value_rupees?: number }>;
  row_count: number;
  truncated: boolean;
}

export interface Difference {
  key: string;
  flat: string | number | null;
  normalized: string | number | null;
  difference_rupees?: number;
}

export interface ComparisonResult {
  question: Comparison;
  title: string;
  flat: Side;
  normalized: Side;
  differences: Difference[];
  differences_total: number;
  anomalies: string[];
  anomalies_total: number;
  why_normalized_is_right: string;
}

type KeyValue = { key: string; value: string };

function side(rows: KeyValue[], money: boolean): Side {
  const kept = rows.slice(0, MAX_ITEMS);
  return {
    rows: kept.map((r) =>
      money ? { key: r.key, value: centsToNumber(r.value), value_rupees: centsToNumber(r.value) / 100 } : { key: r.key, value: r.value },
    ),
    row_count: rows.length,
    truncated: rows.length > MAX_ITEMS,
  };
}

export async function compareDesigns(query: ReadQuery, question: Comparison, orgId: string): Promise<ComparisonResult> {
  const spec = SPECS[question];
  const flat = await query<KeyValue>(spec.flatSql, [orgId]);
  const normalized = await query<KeyValue>(spec.normalizedSql, [orgId]);
  const anomalies = (await query<{ anomaly: string }>(spec.anomaliesSql, [orgId])).map((r) => r.anomaly);

  // Line the two answers up by key and keep only where they disagree.
  const flatByKey = new Map(flat.map((r) => [r.key, r.value]));
  const normalizedByKey = new Map(normalized.map((r) => [r.key, r.value]));
  const keys = [...new Set([...flatByKey.keys(), ...normalizedByKey.keys()])].sort();
  const differences: Difference[] = [];
  for (const key of keys) {
    const a = flatByKey.get(key) ?? null;
    const b = normalizedByKey.get(key) ?? null;
    if (a === b) continue;
    if (spec.money) {
      const flatCents = a === null ? null : centsToNumber(a);
      const normalizedCents = b === null ? null : centsToNumber(b);
      differences.push({
        key,
        flat: flatCents === null ? null : flatCents / 100,
        normalized: normalizedCents === null ? null : normalizedCents / 100,
        difference_rupees: ((normalizedCents ?? 0) - (flatCents ?? 0)) / 100,
      });
    } else {
      differences.push({ key, flat: a, normalized: b });
    }
  }

  return {
    question,
    title: spec.title,
    flat: side(flat, spec.money),
    normalized: side(normalized, spec.money),
    differences: differences.slice(0, MAX_ITEMS),
    differences_total: differences.length,
    anomalies: anomalies.slice(0, MAX_ITEMS),
    anomalies_total: anomalies.length,
    why_normalized_is_right: spec.why,
  };
}
