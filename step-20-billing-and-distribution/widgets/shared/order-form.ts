// The shapes of open_order_form's and create_order's structuredContent (their
// outputSchemas in src/server.ts), and the pure helpers the OrderForm screen
// and the preview use. Kept here, not imported from src/, so widget code never
// pulls in Worker code.
export const MAX_LINES = 20; // create_order's limits, so the form can't build
export const MAX_QUANTITY = 10_000; // an order the server will refuse anyway

export interface FormCustomer {
  customer_id: string;
  name: string; // UNTRUSTED text from the database: render as text only
  city: string;
}
export interface FormProduct {
  product_id: string;
  name: string; // untrusted too
  category: string;
  list_price_cents: number;
  list_price_rupees: number; // for the user's eyes only: create_order sets the price
}
export interface OrderFormData {
  customers: FormCustomer[];
  products: FormProduct[];
  more: { customers: number; products: number };
}

export interface CreatedOrder {
  order: {
    order_id: string;
    order_date: string;
    customer_id: string;
    customer: string;
    city: string;
    lines: Array<{ product_id: string; product: string; quantity: number; unit_price_rupees: number; line_total_rupees: number }>;
    total_rupees: number;
  };
  replayed: boolean;
}

export interface DraftLine {
  product_id: string;
  quantity: number;
}

/**
 * A new idempotency key for one order: 32 random hex characters, which
 * create_order's pattern (8 to 64 letters, digits, - or _) accepts.
 * getRandomValues, not randomUUID: it works in any iframe, secure or not.
 */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * create_order's arguments, built from the form. Only the customer, the lines
 * (product and quantity) and the key: never a price, a company or a user.
 * create_order refuses any other field, copies each price from the database,
 * and takes the company and user from the signed-in token.
 */
export function createOrderArguments(customerId: string, lines: DraftLine[], idempotencyKey: string) {
  return {
    customer_id: customerId,
    items: lines.map((l) => ({ product_id: l.product_id, quantity: l.quantity })),
    idempotency_key: idempotencyKey,
  };
}

/** The total the form shows before the order exists: list price × quantity. */
export function estimateRupees(lines: DraftLine[], products: FormProduct[]): number {
  const cents = lines.reduce((sum, l) => sum + (products.find((p) => p.product_id === l.product_id)?.list_price_cents ?? 0) * l.quantity, 0);
  return cents / 100;
}
