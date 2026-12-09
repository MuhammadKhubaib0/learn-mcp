-- Migration 0002: put the company in flat_sales' key.
--
-- Why a new file instead of editing 0001: 0001 already ran on step-05-dev, and
-- the runner refuses an edited migration (its checksum changes), because then
-- two branches could hold different schemas without anyone noticing. A change
-- to the schema is always a NEW numbered file.
--
-- What changes: 0001 keyed rows by row_no alone, so two companies' spreadsheets
-- could not both have a "row 1". Every key in this bootcamp starts with the
-- company (book lesson 19.4), so the key becomes (org_id, row_no). The seed
-- script needs this to copy the demo spreadsheet into your own company.

alter table staging.flat_sales drop constraint flat_sales_pkey;
alter table staging.flat_sales add primary key (org_id, row_no);
