// get_sales_summary: totals for a period, grouped by month, product or customer.
//
// Plan (why it looks like this):
// 1. Reuse, don't rewrite. The three groupings are exactly step 05's
//    monthly_revenue, top_products and best_customers questions, and the totals
//    are its average_order_value question. Same reviewed SQL, same company
//    filter, same "price actually paid" rule, so the two tools can never
//    disagree about a number.
// 2. Small answers. Product and customer groups are ranked and cut at `limit`;
//    whatever is left is summed into `rest` ("everything else: Rs X"), so the
//    model still sees the whole period's total without every row.
// 3. Both run in the caller's one read-only transaction (forTenant), so the
//    rows and the totals come from the same snapshot of the data.

import type { Query } from "./db";
import { answerQuestion, type Answer, type Question, type Row } from "./questions";

export const GROUP_BY = ["month", "product", "customer"] as const;
export type GroupBy = (typeof GROUP_BY)[number];

const QUESTION_FOR: Record<GroupBy, Question> = {
  month: "monthly_revenue",
  product: "top_products",
  customer: "best_customers",
};

export interface SalesSummary {
  group_by: GroupBy;
  title: string;
  period: Answer["period"];
  data_range: Answer["data_range"];
  totals: {
    orders: number;
    revenue_cents: number;
    revenue_rupees: number;
    average_order_cents: number;
    average_order_rupees: number;
  };
  rows: Row[];
  row_count: number;
  truncated: boolean;
  // Revenue of the groups past the limit, so rows + rest = the period's total.
  rest: { groups: "more than shown"; revenue_cents: number; revenue_rupees: number } | null;
}

export async function getSalesSummary(
  query: Query,
  orgId: string,
  groupBy: GroupBy,
  period: { from: string | null; to: string | null },
  limit: number,
): Promise<SalesSummary> {
  const args = { orgId, from: period.from, to: period.to, limit };
  const groups = await answerQuestion(query, QUESTION_FOR[groupBy], args);
  const totalsAnswer = await answerQuestion(query, "average_order_value", args);
  const t = totalsAnswer.rows[0] ?? {};
  const totals = {
    orders: Number(t.orders ?? 0),
    revenue_cents: Number(t.revenue_cents ?? 0),
    revenue_rupees: Number(t.revenue_rupees ?? 0),
    average_order_cents: Number(t.average_order_cents ?? 0),
    average_order_rupees: Number(t.average_order_rupees ?? 0),
  };

  let rest: SalesSummary["rest"] = null;
  if (groups.truncated) {
    const shown = groups.rows.reduce((sum, r) => sum + Number(r.revenue_cents ?? 0), 0);
    const cents = totals.revenue_cents - shown;
    rest = { groups: "more than shown", revenue_cents: cents, revenue_rupees: cents / 100 };
  }

  return {
    group_by: groupBy,
    title: groups.title,
    period: groups.period,
    data_range: groups.data_range,
    totals,
    rows: groups.rows,
    row_count: groups.row_count,
    truncated: groups.truncated,
    rest,
  };
}
