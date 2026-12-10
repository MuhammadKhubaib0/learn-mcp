-- Step 05, prompt 5: check the normalized design.
--
-- Run on your DEV branch (Neon console -> SQL Editor -> step-11-dev), one block
-- at a time, and predict each result first. Blocks that change data start with
-- BEGIN and end with ROLLBACK; blocks marked "expect an error" show a rule the
-- database enforces, so the error IS the right answer.

-- == 0. Rows at each stage
select 'flat_sales' as stage, count(*) as rows from staging.flat_sales where org_id = 'demo-company'
union all select '1NF sales_1nf',      count(*) from staging.sales_1nf       where org_id = 'demo-company'
union all select '2NF orders_2nf',     count(*) from staging.orders_2nf      where org_id = 'demo-company'
union all select '2NF products_2nf',   count(*) from staging.products_2nf    where org_id = 'demo-company'
union all select '2NF order_lines_2nf',count(*) from staging.order_lines_2nf where org_id = 'demo-company'
union all select '3NF categories',     count(*) from categories   where org_id = 'demo-company'
union all select '3NF customers',      count(*) from customers    where org_id = 'demo-company'
union all select '3NF products',       count(*) from products     where org_id = 'demo-company'
union all select '3NF orders',         count(*) from orders       where org_id = 'demo-company'
union all select '3NF order_items',    count(*) from order_items  where org_id = 'demo-company';

-- == 1. Nothing lost: revenue per month, spreadsheet vs normalized tables
with flat as (
  select date_trunc('month', order_date)::date as month, sum(unit_price_cents * quantity) as cents
  from staging.sales_1nf where org_id = 'demo-company' group by 1
), normalized as (
  select date_trunc('month', o.order_date)::date as month, sum(i.unit_price_cents * i.quantity) as cents
  from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
  where o.org_id = 'demo-company' group by 1
)
select f.month::text, (f.cents / 100)::numeric(14, 2) as flat_pkr, (n.cents / 100)::numeric(14, 2) as normalized_pkr, f.cents = n.cents as same
from flat f full join normalized n using (month)
order by 1;

-- == 2. The cleaning decisions, as they landed
select customer_id, name, email, city from customers
where org_id = 'demo-company' and email in ('orders@madina-store.example', 'buying@alnoor-traders.example');

-- == 2b. Categories: one row each, no "Drinks"
select c.category_id, c.name, count(p.product_id) as products
from categories c left join products p on p.org_id = c.org_id and p.category_id = c.category_id
where c.org_id = 'demo-company' group by c.category_id, c.name order by c.category_id;

-- == 2c. How many orders repeated Madina's city in 2NF (the 3NF problem)
select count(*) as madina_orders_in_2nf
from staging.orders_2nf where org_id = 'demo-company' and customer_email = 'orders@madina-store.example';

-- == 3. THE COPY ON PURPOSE: Cooking Oil, today's price vs prices paid
select p.name, p.list_price_cents / 100 as list_price_today,
       i.unit_price_cents / 100 as price_paid, count(*) as order_lines,
       min(o.order_date)::text as from_date, max(o.order_date)::text as to_date
from products p
join order_items i on i.org_id = p.org_id and i.product_id = p.product_id
join orders o      on o.org_id = i.org_id and o.order_id = i.order_id
where p.org_id = 'demo-company' and p.name = 'Cooking Oil 5L'
group by p.name, p.list_price_cents, i.unit_price_cents order by 5;

-- == 4a. Update anomaly, fixed: Madina's city is ONE row now
begin;
update customers set city = 'Islamabad'
 where org_id = 'demo-company' and email = 'orders@madina-store.example';
rollback;

-- == 4b. Insert anomaly, fixed: a product can exist before anyone buys it
begin;
insert into products (org_id, product_id, name, category_id, list_price_cents)
select 'demo-company', 'P999', 'Green Tea 25 bags', category_id, 45000
from categories where org_id = 'demo-company' and name = 'Beverages';
rollback;

-- == 4c. Delete anomaly, fixed: cancel SO-0044, keep the customer and saffron
begin;
delete from orders where org_id = 'demo-company' and order_id = 'SO-0044';
select (select count(*) from customers where org_id = 'demo-company' and email = 'bismillah.store@example.com') as bismillah_still_there,
       (select count(*) from products  where org_id = 'demo-company' and name = 'Saffron 1g')                    as saffron_still_there,
       (select count(*) from order_items where org_id = 'demo-company' and order_id = 'SO-0044')               as lines_of_so_0044;
rollback;

-- == 5a. Expect an error: another company's order can't point at our customer
begin;
insert into orders (org_id, order_id, customer_id, order_date)
values ('some-other-company', 'SO-9999', 'C001', date '2026-12-01');
rollback;

-- == 5b. Expect an error: an order line can't use another company's product
-- Another company really owns product P900 here; the demo order still can't use it.
begin;
insert into categories (org_id, category_id, name) values ('some-other-company', 'CAT01', 'Electronics');
insert into products (org_id, product_id, name, category_id, list_price_cents)
values ('some-other-company', 'P900', 'Phone Charger', 'CAT01', 150000);
insert into orders (org_id, order_id, customer_id, order_date) values ('demo-company', 'SO-9999', 'C001', date '2026-12-01');
insert into order_items (org_id, order_id, product_id, quantity, unit_price_cents)
values ('demo-company', 'SO-9999', 'P900', 1, 150000);
rollback;

-- == 5c. Expect an error: two customers with the same email in one company
begin;
insert into customers (org_id, customer_id, name, email, city)
values ('demo-company', 'C999', 'Madina Store (copy)', 'orders@madina-store.example', 'Lahore');
rollback;

-- == 5d. Expect an error: a quantity of zero
begin;
update order_items set quantity = 0 where org_id = 'demo-company' and order_id = 'SO-0001';
rollback;

-- == 5e. Expect an error: an order number that doesn't follow the pattern
begin;
insert into orders (org_id, order_id, customer_id, order_date) values ('demo-company', 'order-1', 'C001', date '2026-12-01');
rollback;

-- == 5f. Expect an error: the same category name twice in one company
begin;
insert into categories (org_id, category_id, name) values ('demo-company', 'CAT99', 'Beverages');
rollback;
