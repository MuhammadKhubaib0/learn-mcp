-- Migration 0004: SECOND NORMAL FORM (2NF).
--
-- The rule: in a table whose key has several columns, every other column must
-- depend on the WHOLE key, not on just part of it.
--
-- staging.sales_1nf's key is (org_id, order_id, product_name). Ask of each column
-- "what do I need to know to look this up?":
--   * order_date, customer_name, customer_email, customer_city: only the ORDER
--     (org_id, order_id). They repeat on every line of the order.   -> partial
--   * category: only the PRODUCT (org_id, product_name). It repeats on every
--     sale of that product.                                          -> partial
--   * quantity, unit_price_cents: the order AND the product. "How many bags of
--     rice on order SO-0009, at what price?"                         -> whole key
--
-- The fix: each group moves to a table keyed by exactly what it depends on.
--   orders_2nf       (org_id, order_id)                 the order's facts
--   products_2nf     (org_id, product_name)             the product's facts
--   order_lines_2nf  (org_id, order_id, product_name)   the line's facts
--
-- Moving the data forces a decision the spreadsheet never made: a table with
-- ONE row per order can hold only ONE city for it, and ONE category per product.
-- Where the copies disagree, the majority wins, with mode():
--   * order SO-0106 says Lahore on 1 line and Rawalpindi on 3   -> Rawalpindi
--   * Black Tea is "Beverages" on 20 rows and "Drinks" on 8      -> Beverages
-- These are business decisions written down as SQL, so a reviewer can see them.

create table staging.orders_2nf (
  org_id          text not null,
  order_id        text not null,
  order_date      date not null,
  customer_name   text not null,
  customer_email  text not null,
  customer_city   text not null,
  primary key (org_id, order_id)
);

create table staging.products_2nf (
  org_id        text not null,
  product_name  text not null,
  category      text not null,
  primary key (org_id, product_name)
);

create table staging.order_lines_2nf (
  org_id            text    not null,
  order_id          text    not null,
  product_name      text    not null,
  unit_price_cents  bigint  not null check (unit_price_cents > 0),
  quantity          integer not null check (quantity > 0),
  primary key (org_id, order_id, product_name),
  -- Foreign keys include the company, so a line can't point at another
  -- company's order or product.
  foreign key (org_id, order_id)     references staging.orders_2nf (org_id, order_id),
  foreign key (org_id, product_name) references staging.products_2nf (org_id, product_name)
);

comment on table staging.orders_2nf is
  'Step 05, 2NF: one row per order. Still repeats the customer''s details on every order (fixed in 3NF).';

insert into staging.orders_2nf (org_id, order_id, order_date, customer_name, customer_email, customer_city)
select org_id,
       order_id,
       min(order_date),                                    -- every line has the same date
       mode() within group (order by customer_name),
       min(customer_email),                                -- every line has the same email
       mode() within group (order by customer_city)
from staging.sales_1nf
group by org_id, order_id;

insert into staging.products_2nf (org_id, product_name, category)
select org_id, product_name, mode() within group (order by category)
from staging.sales_1nf
group by org_id, product_name;

insert into staging.order_lines_2nf (org_id, order_id, product_name, unit_price_cents, quantity)
select org_id, order_id, product_name, unit_price_cents, quantity
from staging.sales_1nf;
