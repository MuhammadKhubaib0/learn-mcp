// Two sample companies, for trying the app and for the tests. Invented data.
//
// They use the SAME product codes on purpose, with different names and numbers,
// so an answer from the wrong company is easy to notice.
//
// Rice in the first company is the example worked out by hand in NOTES.md:
//   stock     = 26 opening + 14 in - 30 out + 2 correction = 12
//   on order  = PO-0001, 24 ordered - 14 received  = 10
//   needed    = 50 target - 12 - 10                = 28
//   in packs  = 28 / 12 = 2.33, rounded up to 3    = 36 bags to order

type SampleProduct = { code: string; name: string; unit: string; reorder: number; target: number; otherNames?: string[] };
type SampleSupplier = { name: string; days: number; minOrder: number; note?: string };
type SamplePrice = { code: string; supplier: string; packSize: number; packPrice: number; preferred: boolean };
type SampleOrder = { number: number; supplier: string; status: "waiting" | "approved"; lines: Array<{ code: string; quantity: number }> };
type SampleMovement = { code: string; type: "opening" | "in" | "out" | "damaged" | "correction"; change: number; order?: number };

export type SampleCompany = {
  products: SampleProduct[];
  suppliers: SampleSupplier[];
  prices: SamplePrice[];
  orders: SampleOrder[];
  movements: SampleMovement[];
};

export const KARACHI_TRADERS: SampleCompany = {
  products: [
    { code: "RICE-5", name: "Basmati Rice 5 kg", unit: "bag", reorder: 20, target: 50, otherNames: ["chawal", "چاول"] },
    { code: "SUGAR-1", name: "Sugar 1 kg", unit: "bag", reorder: 30, target: 100, otherNames: ["cheeni", "چینی"] },
    { code: "TEA-500", name: "Black Tea 500 g", unit: "box", reorder: 10, target: 40, otherNames: ["chai patti"] },
    { code: "OIL-1", name: "Cooking Oil 1 L", unit: "bottle", reorder: 24, target: 96 },
    { code: "SALT-800", name: "Salt 800 g", unit: "packet", reorder: 15, target: 60 }, // not counted yet
  ],
  suppliers: [
    { name: "Indus Grains", days: 3, minOrder: 15000, note: "Closed on Fridays." },
    { name: "Clifton Wholesale", days: 1, minOrder: 5000 },
  ],
  prices: [
    { code: "RICE-5", supplier: "Indus Grains", packSize: 12, packPrice: 18000, preferred: true },
    { code: "RICE-5", supplier: "Clifton Wholesale", packSize: 6, packPrice: 9600, preferred: false },
    { code: "SUGAR-1", supplier: "Indus Grains", packSize: 20, packPrice: 3000, preferred: true },
    { code: "TEA-500", supplier: "Clifton Wholesale", packSize: 10, packPrice: 8500, preferred: true },
    { code: "OIL-1", supplier: "Clifton Wholesale", packSize: 12, packPrice: 6600, preferred: true },
  ],
  orders: [
    { number: 1, supplier: "Indus Grains", status: "approved", lines: [{ code: "RICE-5", quantity: 24 }] },
    { number: 2, supplier: "Clifton Wholesale", status: "waiting", lines: [{ code: "TEA-500", quantity: 30 }] },
  ],
  movements: [
    { code: "RICE-5", type: "opening", change: 26 },
    { code: "RICE-5", type: "in", change: 14, order: 1 },
    { code: "RICE-5", type: "out", change: -30 },
    { code: "RICE-5", type: "correction", change: 2 },
    { code: "SUGAR-1", type: "opening", change: 80 },
    { code: "SUGAR-1", type: "damaged", change: -5 },
    { code: "TEA-500", type: "opening", change: 8 },
    { code: "OIL-1", type: "opening", change: 60 },
  ],
};

export const LAHORE_MART: SampleCompany = {
  products: [
    { code: "RICE-5", name: "Sella Rice 5 kg", unit: "sack", reorder: 5, target: 30, otherNames: ["chawal"] },
    { code: "SOAP-3", name: "Bath Soap, pack of 3", unit: "pack", reorder: 12, target: 48, otherNames: ["sabun"] },
    { code: "MILK-1", name: "Long-life Milk 1 L", unit: "carton", reorder: 20, target: 80 },
  ],
  suppliers: [{ name: "Ravi Distributors", days: 2, minOrder: 10000, note: "Ask for Bilal." }],
  prices: [
    { code: "RICE-5", supplier: "Ravi Distributors", packSize: 5, packPrice: 7777, preferred: true },
    { code: "SOAP-3", supplier: "Ravi Distributors", packSize: 24, packPrice: 5333, preferred: true },
    { code: "MILK-1", supplier: "Ravi Distributors", packSize: 12, packPrice: 3111, preferred: true },
  ],
  orders: [{ number: 1, supplier: "Ravi Distributors", status: "waiting", lines: [{ code: "MILK-1", quantity: 60 }] }],
  movements: [
    { code: "RICE-5", type: "opening", change: 91 },
    { code: "SOAP-3", type: "opening", change: 11 },
    { code: "MILK-1", type: "opening", change: 17 },
  ],
};

/** Runs one statement. The transaction must already be set to the company. */
export type Run = (sql: string, params: unknown[]) => Promise<unknown>;

/** Adds one sample company's rows. Rows that are already there are left alone; nothing is deleted. */
export async function addSampleCompany(run: Run, orgId: string, personId: string, c: SampleCompany): Promise<void> {
  for (const p of c.products) {
    await run(`insert into products (org_id, code, name, unit, reorder_level, target_level, created_by)
               values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing`, [orgId, p.code, p.name, p.unit, p.reorder, p.target, personId]);
    for (const name of p.otherNames ?? []) {
      await run("insert into product_other_names (org_id, product_code, name) values ($1, $2, $3) on conflict do nothing", [orgId, p.code, name]);
    }
  }
  for (const s of c.suppliers) {
    await run(`insert into suppliers (org_id, name, delivery_days, min_order, note, created_by)
               values ($1, $2, $3, $4, $5, $6) on conflict do nothing`, [orgId, s.name, s.days, s.minOrder, s.note ?? null, personId]);
  }
  for (const p of c.prices) {
    await run(`insert into product_suppliers (org_id, product_code, supplier_id, pack_size, pack_price, preferred)
               select $1, $2, supplier_id, $4, $5, $6 from suppliers where org_id = $1 and name = $3
               on conflict do nothing`, [orgId, p.code, p.supplier, p.packSize, p.packPrice, p.preferred]);
  }
  for (const o of c.orders) {
    await run(`insert into purchase_orders (org_id, order_number, supplier_id, status, idempotency_key, created_by, decided_by, decided_at)
               select $1, $2, supplier_id, $4, $5, $6, case when $4 = 'waiting' then null else $6 end, case when $4 = 'waiting' then null else now() end
                 from suppliers where org_id = $1 and name = $3
               on conflict do nothing`, [orgId, o.number, o.supplier, o.status, `sample-order-${o.number}`, personId]);
    for (const l of o.lines) {
      await run(`insert into purchase_order_lines (org_id, order_number, product_code, quantity, pack_size, pack_price)
                 select $1, $2, $3, $4, pack_size, pack_price from product_suppliers ps join suppliers s using (org_id, supplier_id)
                  where org_id = $1 and product_code = $3 and s.name = $5
                 on conflict do nothing`, [orgId, o.number, l.code, l.quantity, o.supplier]);
    }
  }
  for (const [i, m] of c.movements.entries()) {
    // Spread over the past days, oldest first.
    await run(`insert into stock_movements (org_id, product_code, type, change, order_number, idempotency_key, recorded_by, recorded_at)
               values ($1, $2, $3, $4, $5, $6, $7, now() - make_interval(days => $8)) on conflict do nothing`,
    [orgId, m.code, m.type, m.change, m.order ?? null, `sample-movement-${i + 1}`, personId, c.movements.length - i]);
  }
}
