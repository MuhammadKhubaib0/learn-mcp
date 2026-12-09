// open_order_form: what the OrderForm screen needs to start, and nothing more.
//
// Plan (why it looks like this):
// 1. Read only. Opening the form saves nothing. The order is created later,
//    when the user presses "Create order" and the screen calls create_order
//    back through the host; that call is checked again from scratch.
// 2. The caller's company only: every query filters on the company from the
//    token (and row-level security filters again underneath). The tool takes
//    no input at all, so there is nothing to point it at another company.
// 3. Prices shown here are for the user's eyes only. create_order never takes a
//    price: it copies products.list_price_cents itself, at the moment of the
//    order, so a changed or tampered price on the screen can't reach the order.
// 4. Small payloads: at most FORM_LIST_MAX customers and products each, with
//    the count of the ones left out, so the result stays small for the model.
import type { Query } from "./db";
import { centsToNumber } from "./questions";

export const FORM_LIST_MAX = 200;

export interface OrderFormData {
  customers: Array<{ customer_id: string; name: string; city: string }>;
  products: Array<{ product_id: string; name: string; category: string; list_price_cents: number; list_price_rupees: number }>;
  more: { customers: number; products: number };
}

export async function loadOrderForm(query: Query, orgId: string): Promise<OrderFormData> {
  const customers = await query<{ customer_id: string; name: string; city: string }>(
    `select customer_id, name, city from customers
     where org_id = $1
     order by name, customer_id
     limit $2`,
    [orgId, FORM_LIST_MAX + 1],
  );
  const products = await query<{ product_id: string; name: string; category: string; list_price_cents: string }>(
    `select p.product_id, p.name, c.name as category, p.list_price_cents::text as list_price_cents
     from products p
     join categories c on c.org_id = p.org_id and c.category_id = p.category_id
     where p.org_id = $1
     order by p.name, p.product_id
     limit $2`,
    [orgId, FORM_LIST_MAX + 1],
  );
  const [counts] = await query<{ customers: number; products: number }>(
    `select (select count(*)::int from customers where org_id = $1) as customers,
            (select count(*)::int from products  where org_id = $1) as products`,
    [orgId],
  );
  return {
    customers: customers.slice(0, FORM_LIST_MAX),
    products: products.slice(0, FORM_LIST_MAX).map((p) => {
      const cents = centsToNumber(p.list_price_cents);
      return { product_id: p.product_id, name: p.name, category: p.category, list_price_cents: cents, list_price_rupees: cents / 100 };
    }),
    more: {
      customers: Math.max(0, (counts?.customers ?? 0) - FORM_LIST_MAX),
      products: Math.max(0, (counts?.products ?? 0) - FORM_LIST_MAX),
    },
  };
}
