-- Migration 0005: THIRD NORMAL FORM (3NF), the design the tools will use.
--
-- The rule: no column depends on another NON-key column. Every fact depends on
-- the key, the whole key, and nothing but the key.
--
-- What breaks it in the 2NF tables:
--   * orders_2nf: order_id -> customer_email -> customer_name, customer_city.
--     The name and city are facts about the CUSTOMER, reached through the email,
--     so they still repeat on every order (Madina's city is on 20 orders).
--   * products_2nf: the category text sits on each product. Strictly, a bare
--     name is not a 3NF break, but a category is a thing of its own: it can be
--     renamed, listed with no products yet, and typed two ways ("Drinks"). So it
--     gets its own table and products point at it.
--
-- The final tables, in the public schema:
--   categories, customers, products, orders, order_items
--
-- Keys (book lesson 19.4): the company comes first in EVERY primary key, and
-- every foreign key includes it, e.g. orders (org_id, customer_id) points at
-- customers (org_id, customer_id). So no row can ever point at another
-- company's row: the database refuses it, whatever the code does. The ids are
-- short business codes (C001, P001, CAT01, SO-0001) checked by a pattern, not
-- random numbers, so a person can read them and the seed script can copy a
-- company's rows to another company without renumbering anything.
--
-- THE COPY WE KEEP ON PURPOSE: order_items.unit_price_cents.
-- products.list_price_cents is today's price; order_items.unit_price_cents is
-- the price on the day of the sale. They look like the same fact, but they are
-- two different facts: when Cooking Oil went from 2650 to 2890 in July, the
-- orders before July must still add up to what the customers actually paid.
-- If revenue read products.list_price_cents, last year's revenue would change
-- every time the catalogue does.
--
-- Cleaning rules used while moving the data (business decisions, in SQL):
--   * a customer's NAME is the one used on most of their orders (a typo is
--     noise: "Al Noor Traders" -> "Al-Noor Traders");
--   * a customer's CITY is the one on their LATEST order (a city is a fact
--     that changes: Madina Store moved to Rawalpindi);
--   * a product's list price is the price on its latest sale.

create table categories (
  org_id       text not null check (org_id <> ''),
  category_id  text not null check (category_id ~ '^CAT[0-9]{2,}$'),
  name         text not null check (length(trim(name)) between 1 and 60),
  primary key (org_id, category_id),
  unique (org_id, name)                         -- "Drinks" and "Beverages" can't both mean tea
);

create table customers (
  org_id       text not null check (org_id <> ''),
  customer_id  text not null check (customer_id ~ '^C[0-9]{3,}$'),
  name         text not null check (length(trim(name)) between 1 and 120),
  email        text not null check (email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  city         text not null check (length(trim(city)) between 1 and 80),
  primary key (org_id, customer_id),
  unique (org_id, email)                        -- one customer record per email, per company
);

create table products (
  org_id            text   not null check (org_id <> ''),
  product_id        text   not null check (product_id ~ '^P[0-9]{3,}$'),
  name              text   not null check (length(trim(name)) between 1 and 120),
  category_id       text   not null,
  list_price_cents  bigint not null check (list_price_cents > 0),
  primary key (org_id, product_id),
  unique (org_id, name),
  foreign key (org_id, category_id) references categories (org_id, category_id)
);

create table orders (
  org_id       text not null check (org_id <> ''),
  order_id     text not null check (order_id ~ '^SO-[0-9]{4,}$'),
  customer_id  text not null,
  order_date   date not null check (order_date >= date '2000-01-01'),
  primary key (org_id, order_id),
  foreign key (org_id, customer_id) references customers (org_id, customer_id)
);

create table order_items (
  org_id            text    not null check (org_id <> ''),
  order_id          text    not null,
  product_id        text    not null,
  quantity          integer not null check (quantity between 1 and 100000),
  unit_price_cents  bigint  not null check (unit_price_cents > 0),   -- the copy on purpose
  primary key (org_id, order_id, product_id),
  -- Cancelling (deleting) an order removes its lines, and nothing else: the
  -- customer and the products live in their own tables now.
  foreign key (org_id, order_id)   references orders (org_id, order_id) on delete cascade,
  foreign key (org_id, product_id) references products (org_id, product_id)
);

-- A primary key comes with an index on its columns in order, so lookups by
-- (org_id, ...) are already fast. These cover the questions the tools will ask
-- that start from another column: a customer's orders, sales by month, sales
-- of a product.
create index orders_by_customer      on orders (org_id, customer_id);
create index orders_by_date          on orders (org_id, order_date);
create index order_items_by_product  on order_items (org_id, product_id);

comment on table categories  is 'Step 05, 3NF: product categories, one row per category per company.';
comment on table customers   is 'Step 05, 3NF: one row per customer per company; name and city stored once.';
comment on table products    is 'Step 05, 3NF: the catalogue; list_price_cents is today''s price.';
comment on table orders      is 'Step 05, 3NF: one row per order; points at its customer.';
comment on table order_items is 'Step 05, 3NF: one row per product on an order; unit_price_cents is the price paid then (a copy on purpose).';

-- ---------------------------------------------------------------------------
-- Move the data from the 2NF tables.

insert into categories (org_id, category_id, name)
select org_id,
       'CAT' || lpad(row_number() over (partition by org_id order by category)::text, 2, '0'),
       category
from (select distinct org_id, category from staging.products_2nf) c;

-- Customer codes follow the date of each customer's first order.
insert into customers (org_id, customer_id, name, email, city)
select org_id,
       'C' || lpad(row_number() over (partition by org_id order by first_order, email)::text, 3, '0'),
       name, email, city
from (
  select o.org_id,
         o.customer_email                                    as email,
         min(o.order_date)                                   as first_order,
         mode() within group (order by o.customer_name)      as name,
         (array_agg(o.customer_city order by o.order_date desc, o.order_id desc))[1] as city
  from staging.orders_2nf o
  group by o.org_id, o.customer_email
) c;

insert into products (org_id, product_id, name, category_id, list_price_cents)
select p.org_id,
       'P' || lpad(row_number() over (partition by p.org_id order by p.product_name)::text, 3, '0'),
       p.product_name,
       c.category_id,
       (select l.unit_price_cents
          from staging.order_lines_2nf l
          join staging.orders_2nf o on o.org_id = l.org_id and o.order_id = l.order_id
         where l.org_id = p.org_id and l.product_name = p.product_name
         order by o.order_date desc, o.order_id desc
         limit 1)
from staging.products_2nf p
join categories c on c.org_id = p.org_id and c.name = p.category;

insert into orders (org_id, order_id, customer_id, order_date)
select o.org_id, o.order_id, c.customer_id, o.order_date
from staging.orders_2nf o
join customers c on c.org_id = o.org_id and c.email = o.customer_email;

insert into order_items (org_id, order_id, product_id, quantity, unit_price_cents)
select l.org_id, l.order_id, p.product_id, l.quantity, l.unit_price_cents
from staging.order_lines_2nf l
join products p on p.org_id = l.org_id and p.name = l.product_name;
