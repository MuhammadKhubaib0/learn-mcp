# Changelog: Stockroom Inventory

Newest first. Each production release gets its Worker version ID. How releases work: `RELEASE.md`.

## Unreleased: 0.19.1

- **Dates and times use the company's time zone** on the screens, in the text answers and in the audit log. They were in UTC, so an order made at 00:43 in Karachi showed the day before. Stored times are unchanged. No migration.

## 0.19.0, 30 December 2026 (Karachi)

- **Production:** `8f235eaa-9f2c-4863-9fa5-7beb2775ed27`, by CI run #1, approved by me. The first deploy by hand was `d4fc8511-574d-47c7-9300-126b20293658`.
- **Staging:** `a3e2bd12-c851-4adf-8beb-f4bfcecf7a31`.
- **The first version:** 21 tools for products, stock, suppliers and purchase orders, four screens, the weekly review skill with each company's own notes, four starter prompts and two resources.
- **Staging and production** are separate, and CI deploys both.
- **Migrations:** Neon 0001 to 0003 and D1 0001 to 0002, already applied to both environments.
