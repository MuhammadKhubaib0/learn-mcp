// The MCP server factory: Stockroom's sales assistant, backed by Neon.
//
// Plan (why it is shaped this way):
// 1. Export a FUNCTION, not a server. createMcpHandler calls it once per request,
//    so every request gets a brand-new McpServer and nothing from one caller can
//    leak into another's response.
// 2. Every tool reaches Neon only through forTenant (src/db.ts): one transaction
//    for the caller's company, through Hyperdrive, as the least-privilege
//    connector role. Read tools ask for a READ ONLY transaction, so even a bug
//    in our SQL can't change data.
// 3. The model never sends SQL. It picks a question from an enum and may pass a
//    date range and a limit; the SQL lives in src/questions.ts, src/compare.ts
//    and src/schema-info.ts, written and reviewed by us. Inputs are STRICT, so
//    an extra field such as "sql" is refused, not silently ignored.
// 4. Every handler is wrapped in withTenant: it receives THIS request's tenant
//    context ({ orgId, userId, role, tier, ... }, resolved once per request by
//    src/tenant.ts from the verified token and the membership table) as its
//    second argument, and every query filters on that company. No tool takes a
//    company or user ID as input: inputs are strict, so an org_id is refused.
// 10. withTenant also writes ONE log line per tool call (book rule 6): company,
//    user, app, tier, request ID, tool, outcome and duration. Never the token,
//    the inputs or any rows. Calls refused before a handler runs (no token, a
//    removed member, an input the schema rejects) write no tool_call line.
// 5. Treat names, descriptions and schemas as prompts. The model sees only that
//    text, so each description says when to use the tool and when to use a
//    sibling instead.
// 6. Answer twice: structuredContent (matching the outputSchema) for programs
//    and widgets, plus a short text for the model. Dates are 'YYYY-MM-DD' text;
//    money comes as exact cents AND rupees, and the text shows rupees.
// 7. Never throw at the model. A database problem returns isError with one
//    clear next step and says nothing was changed; the real error goes to the
//    Worker logs only.
// 8. Set all four annotations on every tool. All but create_order are
//    read-only, so hosts can run them without asking; create_order writes
//    (readOnlyHint false), only adds (destructiveHint false), and a repeat makes
//    another order unless it carries the same idempotency_key.
// 11. Company admin tools (settings, invitations, removals) check the caller's
//    role THEMSELVES, from the role read for this very request, and refuse a
//    member with "Not allowed (403): ...". They act only in the token's
//    company: no input names a company or a person's ID. No tool changes the
//    company a connection acts for; list_my_companies says how to reconnect.
// 9. Lists come a page at a time (list_orders, with a cursor) and totals come
//    summarized (get_sales_summary), so no answer floods the model's context.

import { env } from "cloudflare:workers";
import { McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COMPARISONS, compareDesigns } from "./compare";
import { DatabaseError, forTenant, type Mode, type Query } from "./db";
import { type HasTenant, type TenantContext, tenantNames, tenantOf } from "./tenant";
import { MEMBERS_LIMIT, listCompanyMembers } from "./members";
import { InputError, safeErrorForLog } from "./errors";
import { LIST_DEFAULT_LIMIT, LIST_MAX_LIMIT, listOrders } from "./orders";
import { QUESTIONS, answerQuestion, type Row } from "./questions";
import { TABLES, describeSchema } from "./schema-info";
import { GROUP_BY, getSalesSummary } from "./summary";
import { createOrder, todayUtc } from "./create-order";
import { CURRENCIES, MONTHS, SettingsSchema, clearCache, loadSettings, money, readCache, saveSettings, writeCache } from "./settings";
import { INVITATION_HOURS, inviteMember, listMyCompanies, removeMember } from "./company-admin";

// Input objects are STRICT: an unknown field is an error, not silently dropped.
// The message lists the fields the tool does take.
function strictInput<T extends z.ZodRawShape>(tool: string, shape: T, hint = "") {
  const fields = Object.keys(shape).join(", ") || "(no fields)";
  return z.strictObject(shape, {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? `Unknown field(s): ${issue.keys.join(", ")}. ${tool} takes only: ${fields}.${hint}`
        : undefined, // any other problem keeps its own message
  });
}

// Every error result has the same shape: isError plus one text with a next step.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

// The fields every log line carries, so any line can be traced to a company,
// a person and one request. IDs only: no names, emails, inputs or rows.
export function logFields(tenant: TenantContext) {
  return { orgId: tenant.orgId, userId: tenant.userId, clientId: tenant.clientId, tier: tenant.tier, requestId: tenant.requestId };
}

// What a tool call ended as, for its log line. A refusal (403-style) is not an
// error of ours, so it is counted apart.
type Outcome = "ok" | "refused" | "error" | "threw";
const NOT_ALLOWED = "Not allowed (403)";

/**
 * Wraps a tool handler: hands it this request's tenant context, and writes one
 * tool_call log line when it finishes, whatever happened. If the handler throws
 * (a bug of ours), the model gets a plain error and the log gets the details.
 */
export function withTenant<A, R extends { isError?: boolean; content: Array<{ type: "text"; text: string }> }>(
  tool: string,
  handler: (args: A, tenant: TenantContext, ctx: ServerContext) => Promise<R>,
) {
  return async (args: A, ctx: ServerContext): Promise<R | ReturnType<typeof toolError>> => {
    const tenant = tenantOf(ctx);
    const started = Date.now();
    let outcome: Outcome = "threw";
    try {
      const result = await handler(args, tenant, ctx);
      outcome = !result.isError ? "ok" : result.content[0]?.text.startsWith(NOT_ALLOWED) ? "refused" : "error";
      return result;
    } catch (error) {
      console.error(JSON.stringify({ event: "tool_threw", tool, ...logFields(tenant), ...safeErrorForLog(error) }));
      return toolError("Something went wrong on our side. Nothing was changed. Try again in a minute.");
    } finally {
      console.log(JSON.stringify({ event: "tool_call", tool, ...logFields(tenant), outcome, ms: Date.now() - started }));
    }
  };
}

// Runs one tool's work for the caller's company and turns failures into a clear
// tool error. The log line holds the company, user, request, tool, error code
// and a cleaned message (safeErrorForLog), never rows, SQL or the connection
// string, and the model gets a fixed sentence, never the raw database error
// (book lesson 19.10).
async function fromDatabase<T>(tool: string, tenant: TenantContext, mode: Mode, work: (query: Query, tenant: HasTenant) => Promise<T>) {
  try {
    return { ok: true as const, value: await forTenant(tenant, mode, work) };
  } catch (error) {
    // A problem with the caller's input (a bad cursor, an unknown product) is theirs to fix: say so
    // plainly instead of blaming the database.
    if (error instanceof InputError) return { ok: false as const, error: toolError(error.message) };
    console.error(JSON.stringify({ event: "database_error", tool, ...logFields(tenant), ...safeErrorForLog(error) }));
    const reason = error instanceof DatabaseError ? error.message : "The sales database couldn't answer just now.";
    return { ok: false as const, error: toolError(`${reason} Nothing was changed. Try again in a minute.`) };
  }
}

const NO_DATA =
  "Your company has no sales data yet, so there is nothing to answer from. (A developer can load the demo data with the seed script.)";

// "Rs 278,860" for the text the model reads. structuredContent keeps numbers.
function rupees(value: number): string {
  return `Rs ${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

// One line per row for the text answer: money in rupees, cents left out.
function rowLine(row: Row): string {
  return Object.entries(row)
    .filter(([key]) => !key.endsWith("_cents"))
    .map(([key, value]) => `${key}: ${key.endsWith("_rupees") && typeof value === "number" ? rupees(value) : String(value)}`)
    .join(" · ");
}

const isoDate = (field: string) =>
  z.iso
    .date({ error: `${field} must be a real date written as YYYY-MM-DD, for example 2026-11-01.` })
    .optional();

const cell = z.union([z.string(), z.number(), z.null()]);

export function createServer(): McpServer {
  const server = new McpServer({
    // The name clients show for this server.
    name: "learn-mcp-step-07",
    version: "0.7.0",
  });

  server.registerTool(
    "whoami",
    {
      title: "Who am I signed in as",
      description:
        "Shows who this connection acts for: the signed-in user's name and email, the Stockroom company they connected with, their role in it (admin or member) and the company's tier. Use it when the user asks who they are signed in as, which company they're in, or what they may do. Takes no input.",
      inputSchema: strictInput("whoami", {}),
      outputSchema: z.object({
        userId: z.string().describe("The signed-in user's ID."),
        name: z.string().describe("The signed-in user's name."),
        email: z.string().describe("The signed-in user's email."),
        orgId: z.string().describe("The ID of the company this connection acts in."),
        company: z.string().describe("The company's name."),
        role: z.enum(["admin", "member"]).describe("The user's current role in that company."),
        tier: z.enum(["shared", "dedicated"]).describe("Where the company's data lives: the shared database, or a dedicated one of its own."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withTenant("whoami", async (_args, tenant) => {
      // From the verified token and the membership table, never from input.
      const names = await tenantNames(tenant);
      const result = { userId: tenant.userId, name: names.name, email: names.email, orgId: tenant.orgId, company: names.company, role: tenant.role, tier: tenant.tier };
      return {
        structuredContent: result,
        content: [{ type: "text" as const, text: `Signed in as ${names.name} (${names.email}), ${tenant.role} of ${names.company} (${tenant.tier} tier).` }],
      };
    }),
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describes the company's sales database: each table's purpose, columns and types, primary key, foreign keys, UNIQUE and CHECK rules, and how many rows this company has in it. The tables are customers, categories, products, orders and order_items (the normalized design), plus staging.flat_sales (the old one-sheet spreadsheet). Use it when the user asks how the data is organized, what a table holds, how tables relate, or to explain the design. It does not answer sales questions: use answer_business_question for those.",
      inputSchema: strictInput("describe_schema", {
        table: z
          .enum(TABLES, { error: `table must be one of: ${TABLES.join(", ")}. Leave it out to describe all of them.` })
          .optional()
          .describe("Describe just this table. Leave it out to describe all six."),
      }),
      outputSchema: z.object({
        tables: z.array(z.object({
          table: z.string().describe("schema.table"),
          description: z.string().nullable().describe("What the table holds."),
          rows_for_your_company: z.number().describe("How many rows the caller's company has in it."),
          columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
          primary_key: z.array(z.string()).describe("The columns that identify one row; org_id comes first."),
          foreign_keys: z.array(z.string()).describe("Links to other tables, as SQL; each includes org_id."),
          unique: z.array(z.string()).describe("UNIQUE rules, as SQL."),
          checks: z.array(z.string()).describe("CHECK rules, as SQL."),
        })),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withTenant("describe_schema", async ({ table }, tenant) => {
      const result = await fromDatabase("describe_schema", tenant, "read", (query, t) => describeSchema(query, t.orgId, table));
      if (!result.ok) return result.error;
      const tables = result.value;
      const text = tables.map((t) => [
        `${t.table} (${t.rows_for_your_company} rows for your company): ${t.description ?? ""}`,
        `  columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(", ")}`,
        `  primary key: (${t.primary_key.join(", ")})`,
        ...t.foreign_keys.map((f) => `  ${f}`),
        ...t.unique.map((u) => `  ${u}`),
      ].join("\n"));
      return {
        structuredContent: { tables },
        content: [{ type: "text" as const, text: text.join("\n\n") }],
      };
    }),
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answers one of ten fixed sales questions from the company's sales database (orders, customers, products), for an optional date range. Use it for questions about revenue, best customers, best-selling products, categories, cities, order values, repeat or lapsed customers, unsold products and price changes. Pick the question that matches what the user asked; if none matches, say so instead of guessing. Each answer includes data_range (the company's first and last order dates): the data may end before today, so for \"last month\" or \"this year\" check data_range and pick dates inside it. Money is in rupees (and exact cents). It can't run custom queries.",
      inputSchema: strictInput(
        "answer_business_question",
        {
          question: z
            .enum(QUESTIONS, { error: `question must be one of: ${QUESTIONS.join(", ")}.` })
            .describe(
              "Which question: monthly_revenue (revenue and orders per month), top_products (best sellers by revenue), best_customers (who spent the most), revenue_by_category, revenue_by_city (by each customer's current city), average_order_value (orders, revenue, average order), repeat_customers (two or more orders), inactive_customers (no orders in the period; give from/to), products_not_sold (no sales in the period; give from/to), price_changes (products sold at more than one price).",
            ),
          from: isoDate("from").describe("First day to include, YYYY-MM-DD. Leave out to start at the first order."),
          to: isoDate("to").describe("Last day to include, YYYY-MM-DD. Leave out to go up to the latest order."),
          limit: z
            .number({ error: "limit must be a whole number from 1 to 50." })
            .int("limit must be a whole number from 1 to 50.")
            .min(1, "limit must be at least 1.")
            .max(50, "limit can be at most 50.")
            .default(10)
            .describe("For ranked lists, how many rows to return, 1 to 50. Defaults to 10. Ignored by monthly_revenue, revenue_by_category, revenue_by_city and average_order_value."),
        },
        " Pass only a question name, never SQL.",
      ),
      outputSchema: z.object({
        question: z.enum(QUESTIONS),
        title: z.string(),
        period: z.object({ from: z.string().nullable(), to: z.string().nullable() }).describe("The dates asked for; null means no bound."),
        data_range: z.object({
          first_order_date: z.string().nullable(),
          last_order_date: z.string().nullable(),
          orders: z.number(),
        }).describe("All of the company's orders, whatever the period: use it to pick sensible dates."),
        rows: z.array(z.record(z.string(), cell)).describe("The answer. Dates are YYYY-MM-DD; every *_cents value has a *_rupees twin."),
        row_count: z.number(),
        truncated: z.boolean().describe("True when more rows exist than the limit allowed."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withTenant("answer_business_question", async ({ question, from, to, limit }, tenant) => {
      if (from && to && from > to) {
        return toolError(`from (${from}) is after to (${to}). Swap them, or leave one out. Nothing was run.`);
      }
      const result = await fromDatabase("answer_business_question", tenant, "read", (query, t) =>
        answerQuestion(query, question, { orgId: t.orgId, from: from ?? null, to: to ?? null, limit }));
      if (!result.ok) return result.error;
      const answer = result.value;

      const period = `${answer.period.from ?? "first order"} to ${answer.period.to ?? "latest order"}`;
      let text: string;
      if (answer.data_range.orders === 0) {
        text = NO_DATA;
      } else if (answer.rows.length === 0) {
        text = `${answer.title}, ${period}: no rows. The company's orders run from ${answer.data_range.first_order_date} to ${answer.data_range.last_order_date}.`;
      } else {
        const more = answer.truncated ? `\nMore rows exist; raise limit (up to 50) to see them.` : "";
        text = `${answer.title}, ${period} (data runs ${answer.data_range.first_order_date} to ${answer.data_range.last_order_date}):\n${answer.rows.map((r) => `- ${rowLine(r)}`).join("\n")}${more}`;
      }
      return { structuredContent: answer, content: [{ type: "text" as const, text }] };
    }),
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the normalized tables",
      description:
        "Asks one question of BOTH the old flat spreadsheet (staging.flat_sales, one row per order line with customer and product details copied onto every row) and the normalized tables, then lists where the answers differ and the spreadsheet anomalies that cause it: several products in one cell, a customer with two cities or two spellings, a product in two categories. Use it when the user asks why normalization matters, why the old spreadsheet gave a different or wrong answer, or why a customer had two cities. For ordinary sales questions use answer_business_question.",
      inputSchema: strictInput("compare_designs", {
        question: z
          .enum(COMPARISONS, { error: `question must be one of: ${COMPARISONS.join(", ")}.` })
          .describe(
            "What to compare: monthly_revenue (totals per month), revenue_by_category, customer_count (how many customers), customer_cities (each customer's city), product_categories (each product's category).",
          ),
      }, " Pass only a question name, never SQL."),
      outputSchema: z.object({
        question: z.enum(COMPARISONS),
        title: z.string(),
        flat: z.object({
          rows: z.array(z.object({ key: z.string(), value: z.union([z.string(), z.number()]), value_rupees: z.number().optional() })),
          row_count: z.number(),
          truncated: z.boolean(),
        }).describe("The spreadsheet's answer."),
        normalized: z.object({
          rows: z.array(z.object({ key: z.string(), value: z.union([z.string(), z.number()]), value_rupees: z.number().optional() })),
          row_count: z.number(),
          truncated: z.boolean(),
        }).describe("The normalized tables' answer."),
        differences: z.array(z.object({
          key: z.string(),
          flat: cell,
          normalized: cell,
          difference_rupees: z.number().optional(),
        })).describe("Keys where the two answers disagree (money in rupees)."),
        differences_total: z.number(),
        anomalies: z.array(z.string()).describe("The spreadsheet problems behind the differences, one sentence each."),
        anomalies_total: z.number(),
        why_normalized_is_right: z.string(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withTenant("compare_designs", async ({ question }, tenant) => {
      const result = await fromDatabase("compare_designs", tenant, "read", (query, t) => compareDesigns(query, question, t.orgId));
      if (!result.ok) return result.error;
      const c = result.value;
      if (c.flat.row_count === 0 && c.normalized.row_count === 0) {
        return { structuredContent: c, content: [{ type: "text" as const, text: NO_DATA }] };
      }
      const show = (v: string | number | null) => (v === null ? "(missing)" : typeof v === "number" && question.includes("revenue") ? rupees(v) : String(v));
      const diffs = c.differences.length === 0
        ? "The two designs give the same answer."
        : `${c.differences_total} difference(s):\n${c.differences.map((d) => `- ${d.key}: spreadsheet ${show(d.flat)}, normalized ${show(d.normalized)}`).join("\n")}`;
      const anomalies = c.anomalies.length === 0 ? "" : `\nSpreadsheet anomalies behind it (${c.anomalies_total}):\n${c.anomalies.map((a) => `- ${a}`).join("\n")}`;
      return {
        structuredContent: c,
        content: [{ type: "text" as const, text: `${c.title}: ${diffs}${anomalies}\nWhy the normalized answer is right: ${c.why_normalized_is_right}` }],
      };
    }),
  );

  const orderRow = z.object({
    order_id: z.string(),
    order_date: z.string().describe("YYYY-MM-DD"),
    customer_id: z.string(),
    customer: z.string(),
    city: z.string(),
    lines: z.number().describe("How many different products are on the order."),
    units: z.number(),
    total_cents: z.number(),
    total_rupees: z.number(),
  });
  const dataRange = z.object({
    first_order_date: z.string().nullable(),
    last_order_date: z.string().nullable(),
    orders: z.number(),
  }).describe("All of the company's orders, whatever the filters: use it to pick sensible dates.");

  server.registerTool(
    "list_orders",
    {
      title: "List orders, a page at a time",
      description:
        "Lists the company's individual orders, newest first, one page at a time: order ID, date, customer, city, number of lines, units and total. Filter by date range, customer_id (like C001) or product_id (like P001; orders containing that product). Each page says how many orders match in total, and gives next_cursor when there are more: pass it back as cursor, with the SAME filters, to get the next page. Use it when the user wants to see, browse or page through orders. For totals and rankings use get_sales_summary or answer_business_question instead of paging through everything.",
      inputSchema: strictInput(
        "list_orders",
        {
          from: isoDate("from").describe("First order date to include, YYYY-MM-DD. Leave out for no lower bound."),
          to: isoDate("to").describe("Last order date to include, YYYY-MM-DD. Leave out for no upper bound."),
          customer_id: z
            .string()
            .regex(/^C\d{3,6}$/, "customer_id looks like C001 (a C and digits). Use answer_business_question with best_customers to find IDs.")
            .optional()
            .describe("Only this customer's orders, for example C003."),
          product_id: z
            .string()
            .regex(/^P\d{3,6}$/, "product_id looks like P001 (a P and digits). Use answer_business_question with top_products to find IDs.")
            .optional()
            .describe("Only orders that include this product, for example P007."),
          limit: z
            .number({ error: `limit must be a whole number from 1 to ${LIST_MAX_LIMIT}.` })
            .int(`limit must be a whole number from 1 to ${LIST_MAX_LIMIT}.`)
            .min(1, "limit must be at least 1.")
            .max(LIST_MAX_LIMIT, `limit can be at most ${LIST_MAX_LIMIT}.`)
            .default(LIST_DEFAULT_LIMIT)
            .describe(`Orders per page, 1 to ${LIST_MAX_LIMIT}. Defaults to ${LIST_DEFAULT_LIMIT}.`),
          cursor: z
            .string()
            .min(1)
            .max(200, "cursor is too long to be one list_orders gave out.")
            .optional()
            .describe("next_cursor from the previous page. Leave out for the first page."),
        },
        " Pass only filters and a cursor, never SQL.",
      ),
      outputSchema: z.object({
        orders: z.array(orderRow),
        page: z.object({
          returned: z.number(),
          total_matching: z.number().describe("Orders matching the filters, across all pages."),
          has_more: z.boolean(),
          next_cursor: z.string().nullable().describe("Pass as cursor, with the same filters, for the next page. Null on the last page."),
        }),
        filters: z.object({
          from: z.string().nullable(),
          to: z.string().nullable(),
          customer_id: z.string().nullable(),
          product_id: z.string().nullable(),
        }),
        data_range: dataRange,
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withTenant("list_orders", async ({ from, to, customer_id, product_id, limit, cursor }, tenant) => {
      if (from && to && from > to) {
        return toolError(`from (${from}) is after to (${to}). Swap them, or leave one out. Nothing was run.`);
      }
      const filters = { from: from ?? null, to: to ?? null, customerId: customer_id ?? null, productId: product_id ?? null };
      const result = await fromDatabase("list_orders", tenant, "read", (query, t) =>
        listOrders(query, t, filters, limit, cursor ?? null));
      if (!result.ok) return result.error;
      const page = result.value;
      if (page.data_range.orders === 0) {
        return { structuredContent: page, content: [{ type: "text" as const, text: NO_DATA }] };
      }
      const { returned, total_matching, has_more } = page.page;
      let text: string;
      if (returned === 0) {
        text = `No orders match these filters. The company's orders run from ${page.data_range.first_order_date} to ${page.data_range.last_order_date}.`;
      } else {
        const lines = page.orders.map((o) => `- ${o.order_id} · ${o.order_date} · ${o.customer} (${o.customer_id}), ${o.city} · ${o.lines} line(s), ${o.units} units · ${rupees(o.total_rupees)}`);
        const more = has_more ? `\nMore orders match: call list_orders again with cursor = next_cursor and the same filters.` : "\nThat is the last page.";
        text = `${returned} order(s) of ${total_matching} matching, newest first:\n${lines.join("\n")}${more}`;
      }
      return { structuredContent: page, content: [{ type: "text" as const, text }] };
    }),
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Sales totals by month, product or customer",
      description:
        "Totals for a period: the number of orders, revenue and average order value, plus revenue grouped by month, product (best sellers first) or customer (biggest spenders first). Groups past the limit are summed into rest, so the totals always cover the whole period. Use it for \"how did we do\", \"sales by month\", \"which products or customers brought the most\". Money is what customers actually paid, in rupees and exact cents. For other questions (repeat or inactive customers, unsold products, price changes, cities, categories) use answer_business_question; to see individual orders use list_orders.",
      inputSchema: strictInput(
        "get_sales_summary",
        {
          group_by: z
            .enum(GROUP_BY, { error: `group_by must be one of: ${GROUP_BY.join(", ")}.` })
            .describe("month (revenue and orders per month), product (best sellers by revenue) or customer (who spent the most)."),
          from: isoDate("from").describe("First day to include, YYYY-MM-DD. Leave out to start at the first order."),
          to: isoDate("to").describe("Last day to include, YYYY-MM-DD. Leave out to go up to the latest order."),
          limit: z
            .number({ error: "limit must be a whole number from 1 to 50." })
            .int("limit must be a whole number from 1 to 50.")
            .min(1, "limit must be at least 1.")
            .max(50, "limit can be at most 50.")
            .default(10)
            .describe("For product and customer, how many groups to list, 1 to 50 (the rest are summed). Defaults to 10. Ignored for month."),
        },
        " Pass only a grouping, dates and a limit, never SQL.",
      ),
      outputSchema: z.object({
        group_by: z.enum(GROUP_BY),
        title: z.string(),
        period: z.object({ from: z.string().nullable(), to: z.string().nullable() }).describe("The dates asked for; null means no bound."),
        data_range: dataRange,
        totals: z.object({
          orders: z.number(),
          revenue_cents: z.number(),
          revenue_rupees: z.number(),
          average_order_cents: z.number(),
          average_order_rupees: z.number(),
        }).describe("The whole period, all groups together."),
        rows: z.array(z.record(z.string(), cell)).describe("One row per group. Every *_cents value has a *_rupees twin."),
        row_count: z.number(),
        truncated: z.boolean(),
        rest: z.object({
          groups: z.literal("more than shown"),
          revenue_cents: z.number(),
          revenue_rupees: z.number(),
        }).nullable().describe("Revenue of the groups past the limit; null when every group is shown."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withTenant("get_sales_summary", async ({ group_by, from, to, limit }, tenant) => {
      if (from && to && from > to) {
        return toolError(`from (${from}) is after to (${to}). Swap them, or leave one out. Nothing was run.`);
      }
      const result = await fromDatabase("get_sales_summary", tenant, "read", (query, t) =>
        getSalesSummary(query, t.orgId, group_by, { from: from ?? null, to: to ?? null }, limit));
      if (!result.ok) return result.error;
      const s = result.value;
      if (s.data_range.orders === 0) {
        return { structuredContent: s, content: [{ type: "text" as const, text: NO_DATA }] };
      }
      const period = `${s.period.from ?? "first order"} to ${s.period.to ?? "latest order"}`;
      const head = `${s.title}, ${period}: ${s.totals.orders} orders, revenue ${rupees(s.totals.revenue_rupees)}, average order ${rupees(s.totals.average_order_rupees)}.`;
      const body = s.rows.length === 0
        ? `No sales in this period. The company's orders run from ${s.data_range.first_order_date} to ${s.data_range.last_order_date}.`
        : s.rows.map((r) => `- ${rowLine(r)}`).join("\n");
      const rest = s.rest ? `\n- everything else: ${rupees(s.rest.revenue_rupees)} (raise limit, up to 50, to list more)` : "";
      return { structuredContent: s, content: [{ type: "text" as const, text: `${head}\n${body}${rest}` }] };
    }),
  );

  const MAX_LINES = 20;
  const MAX_QUANTITY = 10_000;
  server.registerTool(
    "create_order",
    {
      title: "Create a sales order",
      description:
        `Records ONE new sales order for an existing customer, with one or more product lines, and returns it with its new order ID (like SO-0142), each line's price and the total. Each line's price is the product's current list price, copied onto the order so later price changes don't alter it. All or nothing: if anything is wrong, nothing is saved and the error says what to fix. Use it only when the user clearly asks to create, place or record an order, with the customer and products and quantities they want; ask them if any of those is unclear rather than guessing. Find customer IDs with list_orders or answer_business_question (best_customers), and product IDs with get_sales_summary (group_by product). Send a NEW idempotency_key (for example a random UUID) for each new order, and the SAME key if you retry the same order after a timeout or error, so it isn't created twice.`,
      inputSchema: strictInput(
        "create_order",
        {
          customer_id: z
            .string({ error: "customer_id is required, for example C003." })
            .regex(/^C\d{3,6}$/, "customer_id looks like C001 (a C and digits). Find IDs with list_orders or answer_business_question (best_customers).")
            .describe("The customer placing the order, for example C003."),
          items: z
            .array(
              z.strictObject({
                product_id: z
                  .string({ error: "Each line needs a product_id, for example P007." })
                  .regex(/^P\d{3,6}$/, "product_id looks like P001 (a P and digits). Find IDs with get_sales_summary (group_by product).")
                  .describe("The product, for example P007."),
                quantity: z
                  .number({ error: `quantity must be a whole number from 1 to ${MAX_QUANTITY}.` })
                  .int(`quantity must be a whole number from 1 to ${MAX_QUANTITY}.`)
                  .min(1, "quantity must be at least 1.")
                  .max(MAX_QUANTITY, `quantity can be at most ${MAX_QUANTITY} on one line.`)
                  .describe("How many units."),
              }, { error: (issue) => issue.code === "unrecognized_keys" ? `Each line takes only product_id and quantity, not ${issue.keys.join(", ")}. The price is set from the product.` : undefined }),
              { error: "items must be a list of { product_id, quantity } lines." },
            )
            .min(1, "An order needs at least one line in items.")
            .max(MAX_LINES, `An order can have at most ${MAX_LINES} lines.`)
            .refine(
              (items) => new Set(items.map((i) => i.product_id)).size === items.length,
              "Each product may appear on only one line. Add the quantities together instead.",
            )
            .describe(`The lines: 1 to ${MAX_LINES}, each a product_id and a quantity, each product once.`),
          order_date: isoDate("order_date").describe("The order's date, YYYY-MM-DD, today or earlier. Leave out for today (UTC)."),
          idempotency_key: z
            .string()
            .regex(/^[A-Za-z0-9_-]{8,64}$/, "idempotency_key must be 8 to 64 letters, digits, - or _, for example a UUID.")
            .optional()
            .describe("A new random key (for example a UUID) for each new order; the same key when retrying that order."),
        },
        " Pass only the customer, the lines, an optional date and an optional idempotency_key, never prices or SQL.",
      ),
      outputSchema: z.object({
        order: z.object({
          order_id: z.string(),
          order_date: z.string().describe("YYYY-MM-DD"),
          customer_id: z.string(),
          customer: z.string(),
          city: z.string(),
          created_by: z.string().nullable().describe("The user who created it."),
          idempotency_key: z.string().nullable(),
          lines: z.array(z.object({
            product_id: z.string(),
            product: z.string(),
            quantity: z.number(),
            unit_price_cents: z.number().describe("The list price at the moment of the order, copied onto the order."),
            unit_price_rupees: z.number(),
            line_total_cents: z.number(),
            line_total_rupees: z.number(),
          })),
          total_cents: z.number(),
          total_rupees: z.number(),
        }),
        replayed: z.boolean().describe("True when this idempotency_key had already created the order, so this call returned it without creating another."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    withTenant("create_order", async ({ customer_id, items, order_date, idempotency_key }, tenant) => {
      const today = todayUtc();
      if (order_date && order_date > today) {
        return toolError(`order_date ${order_date} is in the future (today is ${today} UTC). Use today or an earlier date, or leave it out for today. Nothing was saved.`);
      }
      if (order_date && order_date < "2000-01-01") {
        return toolError("order_date must be 2000-01-01 or later. Nothing was saved.");
      }
      const result = await fromDatabase("create_order", tenant, "write", (query, t) =>
        createOrder(query, {
          orgId: t.orgId,
          userId: t.userId,
          customerId: customer_id,
          items,
          orderDate: order_date ?? null,
          idempotencyKey: idempotency_key ?? null,
        }));
      if (!result.ok) return result.error;
      const { order, replayed } = result.value;
      const lines = order.lines.map((l) => `- ${l.product} (${l.product_id}): ${l.quantity} × ${rupees(l.unit_price_rupees)} = ${rupees(l.line_total_rupees)}`);
      const head = replayed
        ? `Order ${order.order_id} already existed for this idempotency_key, so nothing new was created. It is:`
        : `Created order ${order.order_id} on ${order.order_date} for ${order.customer} (${order.customer_id}), ${order.city}:`;
      return {
        structuredContent: result.value,
        content: [{ type: "text" as const, text: `${head}\n${lines.join("\n")}\nTotal: ${rupees(order.total_rupees)}` }],
      };
    }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description: `Lists the people in the signed-in user's Stockroom company: name, email, role (admin or member) and when they joined, oldest first, up to ${MEMBERS_LIMIT}. Only company admins may use it; for anyone else it returns a "not allowed" error, so don't retry it for a member. Use it when an admin asks who is in their company or who the admins are. Takes no input: it always lists the caller's own company.`,
      inputSchema: strictInput("list_company_members", {}),
      outputSchema: z.object({
        members: z.array(z.object({
          userId: z.string().describe("The member's user ID."),
          name: z.string().describe("The member's name."),
          email: z.string().describe("The member's email."),
          role: z.string().describe("Their role in the company: admin or member."),
          joinedAt: z.string().describe("When they joined the company, ISO 8601 in UTC."),
        })),
        truncated: z.boolean().describe(`True when the company has more than ${MEMBERS_LIMIT} members and only the first ${MEMBERS_LIMIT} are shown.`),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withTenant("list_company_members", async (_args, tenant) => {
      // The role was read from the membership table for this very request.
      if (tenant.role !== "admin") {
        return toolError(
          "Not allowed (403): only company admins can list the company's members, and you're a member. Nothing was listed. Ask one of your company's admins if you need this.",
        );
      }
      let page;
      try {
        page = await listCompanyMembers(tenant.orgId);
      } catch (error) {
        console.error(JSON.stringify({ event: "storage_error", tool: "list_company_members", ...logFields(tenant), ...safeErrorForLog(error) }));
        return toolError("The member list is not available right now. Nothing was listed. Try again in a minute.");
      }
      const lines = page.members.map((m) => `- ${m.name} <${m.email}>, ${m.role}, joined ${m.joinedAt.slice(0, 10)} (${m.userId})`);
      const more = page.truncated ? `\nOnly the first ${MEMBERS_LIMIT} members are shown.` : "";
      return {
        structuredContent: page,
        content: [{ type: "text" as const, text: `${page.members.length} member(s) in your company:\n${lines.join("\n")}${more}` }],
      };
    }),
  );

  // The same refusal everywhere, so the model (and the log line) can tell a
  // "you may not" apart from a failure: it starts with NOT_ALLOWED.
  const adminOnly = (what: string) =>
    toolError(`${NOT_ALLOWED}: only company admins can ${what}, and you're a member. Nothing was changed. Ask one of your company's admins.`);

  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "Lists every Stockroom company the signed-in user belongs to, with their role in each, and marks the one this connection acts for (current). Use it when the user asks which companies they're in, or wants to work in another company. This connection can't switch companies, and no tool can: to work in another company, the user disconnects and reconnects this app and picks that company while signing in. Takes no input.",
      inputSchema: strictInput("list_my_companies", {}),
      outputSchema: z.object({
        companies: z.array(z.object({
          companyId: z.string().describe("The company's ID."),
          name: z.string().describe("The company's name."),
          role: z.string().describe("The user's role there: admin or member."),
          current: z.boolean().describe("True for the company this connection acts for."),
        })),
        how_to_switch: z.string().describe("How to work in another company: reconnect the app and pick it."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withTenant("list_my_companies", async (_args, tenant) => {
      let companies;
      try {
        companies = await listMyCompanies(tenant);
      } catch (error) {
        console.error(JSON.stringify({ event: "storage_error", tool: "list_my_companies", ...logFields(tenant), ...safeErrorForLog(error) }));
        return toolError("Your company list is not available right now. Try again in a minute.");
      }
      const how_to_switch = companies.length > 1
        ? "This connection stays in its current company. To work in another one, disconnect and reconnect this app, and pick that company when you sign in."
        : "You belong to one company only, so there is nothing to switch to.";
      const lines = companies.map((c) => `- ${c.name}: ${c.role}${c.current ? " (this connection)" : ""}`);
      return {
        structuredContent: { companies, how_to_switch },
        content: [{ type: "text" as const, text: `You belong to ${companies.length} compan${companies.length === 1 ? "y" : "ies"}:\n${lines.join("\n")}\n${how_to_switch}` }],
      };
    }),
  );

  const settingsText = (s: z.infer<typeof SettingsSchema>) =>
    `currency ${s.currency}, fiscal year starts in ${MONTHS[s.fiscal_year_start_month - 1]}, large-sale threshold ${money(s.currency, s.sales_threshold_cents)} (last changed ${s.updated_at})`;
  const settingsOut = SettingsSchema.extend({
    sales_threshold: z.number().describe("The threshold in the currency's main unit (rupees, dollars...)."),
  });
  const withAmount = (s: z.infer<typeof SettingsSchema>) => ({ ...s, sales_threshold: s.sales_threshold_cents / 100 });

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Shows the signed-in user's company settings: its currency, the month its fiscal year starts, and the large-sale threshold (an order at or above it counts as a large sale). Any member may read them. Use it before answering questions that depend on them, such as \"this fiscal year\" or \"large orders\". If they aren't set yet, it says so: don't assume defaults. Takes no input.",
      inputSchema: strictInput("get_company_settings", {}),
      outputSchema: z.object({
        configured: z.boolean().describe("False when an admin hasn't set the settings yet."),
        settings: settingsOut.nullable(),
        source: z.enum(["cache", "database"]).describe("Where this answer came from. The cache holds a copy for at most 60 seconds."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withTenant("get_company_settings", async (_args, tenant) => {
      const cached = await readCache(tenant).catch(() => null);
      if (cached) {
        return {
          structuredContent: { configured: true, settings: withAmount(cached), source: "cache" as const },
          content: [{ type: "text" as const, text: `Company settings: ${settingsText(cached)}.` }],
        };
      }
      const result = await fromDatabase("get_company_settings", tenant, "read", (query, t) => loadSettings(query, t));
      if (!result.ok) return result.error;
      const saved = result.value;
      if (!saved) {
        return {
          structuredContent: { configured: false, settings: null, source: "database" as const },
          content: [{ type: "text" as const, text: "Your company's settings (currency, fiscal year start, large-sale threshold) aren't set yet. A company admin can set them with update_company_settings. Don't assume defaults." }],
        };
      }
      // A cache that won't fill is not the user's problem: answer anyway, log it.
      await writeCache(tenant, saved).catch((error) =>
        console.error(JSON.stringify({ event: "cache_error", tool: "get_company_settings", ...logFields(tenant), ...safeErrorForLog(error) })));
      return {
        structuredContent: { configured: true, settings: withAmount(saved), source: "database" as const },
        content: [{ type: "text" as const, text: `Company settings: ${settingsText(saved)}.` }],
      };
    }),
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Change company settings",
      description:
        "Changes the signed-in user's company settings: currency, the month its fiscal year starts (1 = January ... 7 = July), and the large-sale threshold. Only company admins may use it; for a member it returns a \"not allowed\" error, so don't retry it. Give only the fields to change; the first time, all three are needed. Use it only when an admin clearly asks to change these settings, and confirm the new values with them first. It replaces the old values.",
      inputSchema: strictInput("update_company_settings", {
        currency: z
          .enum(CURRENCIES, { error: `currency must be one of: ${CURRENCIES.join(", ")}.` })
          .optional()
          .describe(`The company's currency: ${CURRENCIES.join(", ")}.`),
        fiscal_year_start_month: z
          .number({ error: "fiscal_year_start_month must be a whole number from 1 (January) to 12 (December)." })
          .int("fiscal_year_start_month must be a whole number from 1 (January) to 12 (December).")
          .min(1, "fiscal_year_start_month must be 1 (January) to 12 (December).")
          .max(12, "fiscal_year_start_month must be 1 (January) to 12 (December).")
          .optional()
          .describe("The month the fiscal year starts: 1 = January ... 7 = July (Pakistan) ... 12 = December."),
        sales_threshold: z
          .number({ error: "sales_threshold must be a number, for example 50000." })
          .min(0, "sales_threshold can't be negative.")
          .max(10_000_000_000, "sales_threshold can be at most 10,000,000,000.")
          .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "sales_threshold may have at most 2 decimal places.")
          .optional()
          .describe("An order at or above this total, in the company's currency's main unit (for example 50000 rupees), counts as a large sale."),
      }, " Settings are always for your own company."),
      outputSchema: z.object({ settings: settingsOut }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    withTenant("update_company_settings", async ({ currency, fiscal_year_start_month, sales_threshold }, tenant) => {
      if (tenant.role !== "admin") return adminOnly("change the company's settings");
      if (currency === undefined && fiscal_year_start_month === undefined && sales_threshold === undefined) {
        return toolError("Give at least one of currency, fiscal_year_start_month or sales_threshold. Nothing was changed.");
      }
      const change = {
        currency,
        fiscal_year_start_month,
        sales_threshold_cents: sales_threshold === undefined ? undefined : Math.round(sales_threshold * 100),
      };
      // 1) Neon first, committed...
      const result = await fromDatabase("update_company_settings", tenant, "write", (query, t) => saveSettings(query, t, change));
      if (!result.ok) return result.error;
      if ("missing" in result.value) {
        return toolError(`Your company has no settings yet, so the first change must give all three. Missing: ${result.value.missing.join(", ")}. Nothing was changed.`);
      }
      const saved = result.value.saved;
      // 2) ...then the cached copy goes, so the next read comes from Neon.
      let note = "";
      try {
        await clearCache(tenant);
      } catch (error) {
        console.error(JSON.stringify({ event: "cache_error", tool: "update_company_settings", ...logFields(tenant), ...safeErrorForLog(error) }));
        note = " (Saved, but the old copy may still show for up to a minute.)";
      }
      return {
        structuredContent: { settings: withAmount(saved) },
        content: [{ type: "text" as const, text: `Saved. Company settings are now: ${settingsText(saved)}.${note}` }],
      };
    }),
  );

  const email = (what: string) =>
    z.email({ error: `${what} must be an email address, for example ali@example.com.` }).max(254, `${what} is too long to be an email address.`);

  server.registerTool(
    "invite_member",
    {
      title: "Invite someone to the company",
      description:
        `Invites a person, by email, into the signed-in user's company as a member or an admin, and returns a link for them to accept within ${INVITATION_HOURS} hours. Stockroom sends NO email: give the link to the admin to pass on themselves. The person accepts on that page, signed in with exactly that email, and it must be a verified email. Inviting the same email again renews the same invitation. Only company admins may use it; for a member it returns a "not allowed" error. Use it only when an admin clearly asks to invite someone.`,
      inputSchema: strictInput("invite_member", {
        email: email("email").describe("The invitee's email address. They must sign in with exactly this email to accept."),
        role: z.enum(["member", "admin"], { error: "role must be member or admin." }).default("member").describe("Their role once they accept: member (default) or admin."),
      }, " People are invited by email into your own company only."),
      outputSchema: z.object({
        invitation: z.object({
          email: z.string(),
          role: z.enum(["member", "admin"]),
          expires_at: z.string().describe("ISO 8601, UTC."),
          accept_url: z.string().describe("The page the invitee opens, signed in, to accept."),
          renewed: z.boolean().describe("True when a pending invitation for this email was renewed instead of a new one made."),
        }),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withTenant("invite_member", async ({ email: invitee, role }, tenant) => {
      if (tenant.role !== "admin") return adminOnly("invite people to the company");
      let result;
      try {
        result = await inviteMember(tenant, invitee, role);
      } catch (error) {
        console.error(JSON.stringify({ event: "storage_error", tool: "invite_member", ...logFields(tenant), ...safeErrorForLog(error) }));
        return toolError("The invitation couldn't be saved just now. Nothing was changed. Try again in a minute.");
      }
      if (result.kind === "already_member") {
        return toolError(`${result.email} is already a member of your company. Nothing was changed.`);
      }
      const accept_url = `${env.BETTER_AUTH_URL}/accept-invitation?id=${encodeURIComponent(result.invitationId)}`;
      const invitation = { email: result.email, role: result.role, expires_at: result.expiresAt, accept_url, renewed: result.renewed };
      return {
        structuredContent: { invitation },
        content: [{
          type: "text" as const,
          text: `${result.renewed ? "Renewed the invitation" : "Invited"} ${result.email} as ${result.role}, valid until ${result.expiresAt}. Stockroom sends no email: send them this link yourself: ${accept_url}\nThey must open it signed in with exactly ${result.email}, and that email must be verified.`,
        }],
      };
    }),
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove someone from the company",
      description:
        "Removes a person, by email, from the signed-in user's company. They lose access at once: their very next call to Stockroom is refused, even from an app they already connected. Their account and the company's data stay. You can't remove yourself or the company's last admin. Only company admins may use it; for a member it returns a \"not allowed\" error. Use it only when an admin clearly asks to remove that person, and confirm with them first: it can't be undone except by inviting them again.",
      inputSchema: strictInput("remove_member", {
        email: email("email").describe("The email of the person to remove, as list_company_members shows it."),
      }, " People are named by email, in your own company only."),
      outputSchema: z.object({
        removed: z.object({ email: z.string(), name: z.string(), role: z.string() }),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    withTenant("remove_member", async ({ email: target }, tenant) => {
      if (tenant.role !== "admin") return adminOnly("remove people from the company");
      let result;
      try {
        result = await removeMember(tenant, target);
      } catch (error) {
        console.error(JSON.stringify({ event: "storage_error", tool: "remove_member", ...logFields(tenant), ...safeErrorForLog(error) }));
        return toolError("The member couldn't be removed just now. Nothing was changed. Try again in a minute.");
      }
      switch (result.kind) {
        case "self":
          return toolError("You can't remove yourself. Ask another admin to do it. Nothing was changed.");
        case "last_admin":
          return toolError(`${result.email} is the company's last admin, so they can't be removed. Make someone else an admin first. Nothing was changed.`);
        case "not_member":
          return toolError(`${result.email} isn't a member of your company. Nothing was changed. Check list_company_members for the exact email.`);
        case "removed":
          return {
            structuredContent: { removed: { email: result.email, name: result.name, role: result.role } },
            content: [{ type: "text" as const, text: `Removed ${result.name} <${result.email}> (${result.role}) from your company. Their next call to Stockroom will be refused.` }],
          };
      }
    }),
  );

  return server;
}
