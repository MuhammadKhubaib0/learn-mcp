-- Migration 0003: FIRST NORMAL FORM (1NF).
--
-- The rule: every cell holds ONE value, and every row can be told apart by a key.
--
-- What breaks it in staging.flat_sales:
--   * product_name, category, unit_price and quantity: 5 rows hold LISTS, e.g.
--     product_name 'Sugar 1kg, Mineral Water 1.5L x6, Dishwash Liquid 1L' with
--     unit_price '160, 540, 495'. SQL can't total, join or check such a cell.
--   * unit_price and quantity are text, so nothing stops '12 bags' or '' there.
--
-- The fix: split every list into one row per product, and give each column a
-- real type. The new key is (org_id, order_id, product_name): one company, one
-- order, one product. (Each product appears at most once per order.)
--
-- Money is stored as whole paisa (cents) in a bigint, as book lesson 19.4 does:
-- integers add up exactly, and "how many decimals?" is never a question.

create table staging.sales_1nf (
  org_id            text    not null,
  order_id          text    not null,
  product_name      text    not null,
  order_date        date    not null,
  customer_name     text    not null,
  customer_email    text    not null,
  customer_city     text    not null,
  category          text    not null,
  unit_price_cents  bigint  not null check (unit_price_cents > 0),
  quantity          integer not null check (quantity > 0),
  source_row_no     integer not null,   -- the spreadsheet row it came from, for tracing
  primary key (org_id, order_id, product_name)
);

comment on table staging.sales_1nf is
  'Step 05, 1NF: flat_sales with one value per cell (lists split into rows) and real types.';

-- unnest() with several arrays walks them side by side: item 1 of each list,
-- then item 2, and so on. A row whose lists have different lengths gets a NULL,
-- the NOT NULL rule fails, and the whole migration rolls back instead of
-- loading a half-right row. A ::integer cast that fails does the same.
insert into staging.sales_1nf
  (org_id, order_id, product_name, order_date, customer_name, customer_email,
   customer_city, category, unit_price_cents, quantity, source_row_no)
select f.org_id,
       f.order_id,
       trim(item.product_name),
       f.order_date,
       f.customer_name,
       f.customer_email,
       f.customer_city,
       trim(item.category),
       round(trim(item.unit_price)::numeric * 100)::bigint,
       trim(item.quantity)::integer,
       f.row_no
from staging.flat_sales f
cross join lateral unnest(
  string_to_array(f.product_name, ','),
  string_to_array(f.category,     ','),
  string_to_array(f.unit_price,   ','),
  string_to_array(f.quantity,     ',')
) as item(product_name, category, unit_price, quantity);
