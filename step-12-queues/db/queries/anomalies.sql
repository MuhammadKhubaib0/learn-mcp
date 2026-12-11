-- Step 05, prompt 4: the three anomalies of the flat spreadsheet.
--
-- Run these on your DEV branch (step-12-dev): Neon console -> SQL Editor, pick
-- the branch, paste one block at a time. Predict each result before you run it.
-- Every block that changes data starts with BEGIN and ends with ROLLBACK, so the
-- table is exactly as migration 0001 left it afterwards. (This file is not a
-- migration: the runner only reads db/migrations/.)

-- == 0. What the spreadsheet holds
select count(*)                        as rows,
       count(distinct order_id)        as orders,
       count(distinct customer_email)  as customers,
       min(order_date)::text           as first_sale,  -- ::text: show the date exactly as stored
       max(order_date)::text           as last_sale
from staging.flat_sales
where org_id = 'demo-company';

-- == 1a. UPDATE ANOMALY: one customer, two answers
-- Each customer's city and name are copied onto every row, so they can drift.
select customer_email,
       array_agg(distinct customer_name) as names,
       array_agg(distinct customer_city) as cities,
       count(*)                          as rows_holding_a_copy
from staging.flat_sales
where org_id = 'demo-company'
group by customer_email
having count(distinct customer_city) > 1 or count(distinct customer_name) > 1;

-- == 1b. UPDATE ANOMALY: one order that disagrees with itself
select order_id, order_date::text as order_date, array_agg(customer_city order by row_no) as city_on_each_line
from staging.flat_sales
where org_id = 'demo-company'
group by order_id, order_date
having count(distinct customer_city) > 1;

-- == 1c. UPDATE ANOMALY: fixing ONE fact means changing MANY rows
-- Madina Store's address is one fact. Watch how many rows must change to fix it.
begin;
update staging.flat_sales
   set customer_city = 'Rawalpindi'
 where org_id = 'demo-company' and customer_email = 'orders@madina-store.example'
   and customer_city <> 'Rawalpindi';
select count(*) filter (where customer_city = 'Rawalpindi') as rows_now_rawalpindi,
       count(*)                                            as madina_rows_in_total
from staging.flat_sales
where org_id = 'demo-company' and customer_email = 'orders@madina-store.example';
rollback;

-- == 1d. UPDATE ANOMALY: the same drift for a product's category
select product_name, category, count(*) as rows
from staging.flat_sales
where org_id = 'demo-company' and product_name = 'Black Tea 950g'
group by product_name, category
order by rows desc;

-- == 2. INSERT ANOMALY: a new product can't exist until someone buys it
-- Stockroom adds "Green Tea 25 bags" to the catalogue today. Nobody has ordered
-- it yet, so there is no order_id, date or customer to put on the row.
begin;
insert into staging.flat_sales (row_no, org_id, product_name, category, unit_price)
values (10001, 'demo-company', 'Green Tea 25 bags', 'Beverages', '450');
rollback;

-- == 3a. DELETE ANOMALY: before
select (select count(*) from staging.flat_sales where org_id = 'demo-company' and customer_email = 'bismillah.store@example.com') as bismillah_rows,
       (select count(*) from staging.flat_sales where org_id = 'demo-company' and product_name = 'Saffron 1g')                   as saffron_rows;

-- == 3b. DELETE ANOMALY: cancel one order, lose a customer and a product
-- Bismillah General Store cancels order SO-0044. We only meant to remove the
-- order, but that row was the only record of the customer AND of saffron.
begin;
delete from staging.flat_sales where org_id = 'demo-company' and order_id = 'SO-0044';
select (select count(*) from staging.flat_sales where org_id = 'demo-company' and customer_email = 'bismillah.store@example.com') as bismillah_rows,
       (select count(*) from staging.flat_sales where org_id = 'demo-company' and product_name = 'Saffron 1g')                   as saffron_rows;
rollback;

-- == 4. Preview of prompt 5 (1NF): rows with several products in one cell
select row_no, order_id, product_name, unit_price, quantity
from staging.flat_sales
where org_id = 'demo-company' and product_name like '%,%'
order by row_no;
