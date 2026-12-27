-- Migration 0007: who created an order, and a key that makes retries safe.
--
-- created_by: the signed-in user (Better Auth user ID, from the verified token)
--   who created the order with create_order. NULL for the orders imported from
--   the spreadsheet, which no user of this system created. So every write
--   through the server is traceable to a person.
--
-- idempotency_key: chosen by the caller (the model) for ONE new order. If the
--   call times out and the model retries with the SAME key, create_order
--   returns the order it already made instead of making a second one. NULL for
--   imported orders and for calls that don't send a key.
--
-- Both are new, nullable columns: adding them changes no existing row, so
-- step 05's queries and the demo data are untouched. The connector role's
-- table-level SELECT and INSERT rights (0006) cover new columns automatically.

alter table orders
  add column created_by      text check (created_by <> ''),
  add column idempotency_key text check (idempotency_key ~ '^[A-Za-z0-9_-]{8,64}$');

-- A key is unique within ONE company (company first, as every key in this
-- schema). Two companies may happen to choose the same key without either
-- learning anything about the other; a UNIQUE that ignored the company would
-- answer "already exists" for another company's key (book lesson 19.10).
-- NULLs never clash, so orders without a key are unaffected.
alter table orders
  add constraint orders_idempotency_key_unique unique (org_id, idempotency_key);

comment on column orders.created_by is 'Step 06: the user who created the order through create_order; NULL for imported orders.';
comment on column orders.idempotency_key is 'Step 06: the caller''s key for one new order, so a retry returns it instead of creating a duplicate.';
