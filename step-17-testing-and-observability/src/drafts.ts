// The database side of the draft-order tools (step 11).
//
// The draft itself lives in the person's UserState Durable Object
// (src/user-state.ts) and holds only IDs and quantities. Everything that only
// the database knows comes from here, inside forTenant, for the caller's
// company only:
// - checkDraftIds: before add_to_draft changes the draft, the customer and
//   products must exist IN THIS COMPANY. The "not found" message is the same
//   whether an ID doesn't exist at all or belongs to another company (every
//   lookup filters on the caller's company), as in create_order.
// - priceDraft: what view_draft and add_to_draft show: names and CURRENT list
//   prices, read now. The draft never stores a price, so a price change between
//   building the draft and submitting it is shown, and the order is charged the
//   price at the moment of submit (create_order copies it inside its insert).
import type { Query } from "./db";
import { InputError } from "./errors";
import type { Draft } from "./user-state";

export async function checkDraftIds(query: Query, orgId: string, customerId: string | undefined, productIds: string[]): Promise<void> {
  if (customerId) {
    const [customer] = await query<{ customer_id: string }>(
      "select customer_id from customers where org_id = $1 and customer_id = $2", [orgId, customerId]);
    if (!customer) {
      throw new InputError(`No customer ${customerId} in your company. Find customer IDs with list_orders or answer_business_question (best_customers). Your draft was not changed.`);
    }
  }
  if (productIds.length > 0) {
    const found = await query<{ product_id: string }>(
      "select product_id from products where org_id = $1 and product_id = any($2::text[])", [orgId, productIds]);
    const known = new Set(found.map((p) => p.product_id));
    const unknown = productIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new InputError(`No product ${unknown.join(", ")} in your company. Find product IDs with find_products. Your draft was not changed.`);
    }
  }
}

export interface PricedDraft {
  draft_id: string;
  customer_id: string | null;
  customer: string | null;
  city: string | null;
  lines: Array<{
    product_id: string;
    product: string | null; // null: no longer in your company
    quantity: number;
    unit_price_cents: number | null;
    unit_price_rupees: number | null;
    line_total_cents: number | null;
    line_total_rupees: number | null;
  }>;
  estimated_total_cents: number;
  estimated_total_rupees: number;
  missing: { customer: boolean; products: string[] };
  created_at: string;
  updated_at: string;
}

/** The draft with names and current list prices, read now from the caller's company. */
export async function priceDraft(query: Query, orgId: string, draft: Draft): Promise<PricedDraft> {
  const [customer] = draft.customer_id
    ? await query<{ name: string; city: string }>("select name, city from customers where org_id = $1 and customer_id = $2", [orgId, draft.customer_id])
    : [];
  const ids = draft.lines.map((l) => l.product_id);
  const products = ids.length === 0 ? [] : await query<{ product_id: string; name: string; list_price_cents: number }>(
    "select product_id, name, list_price_cents from products where org_id = $1 and product_id = any($2::text[])", [orgId, ids]);
  const byId = new Map(products.map((p) => [p.product_id, p]));
  const lines = draft.lines.map((l) => {
    const p = byId.get(l.product_id);
    const price = p ? Number(p.list_price_cents) : null;
    const total = price === null ? null : price * l.quantity;
    return {
      product_id: l.product_id,
      product: p?.name ?? null,
      quantity: l.quantity,
      unit_price_cents: price,
      unit_price_rupees: price === null ? null : price / 100,
      line_total_cents: total,
      line_total_rupees: total === null ? null : total / 100,
    };
  });
  const totalCents = lines.reduce((sum, l) => sum + (l.line_total_cents ?? 0), 0);
  return {
    draft_id: draft.draft_id,
    customer_id: draft.customer_id,
    customer: customer?.name ?? null,
    city: customer?.city ?? null,
    lines,
    estimated_total_cents: totalCents,
    estimated_total_rupees: totalCents / 100,
    missing: {
      customer: draft.customer_id !== null && !customer,
      products: lines.filter((l) => l.product === null).map((l) => l.product_id),
    },
    created_at: draft.created_at,
    updated_at: draft.updated_at,
  };
}
