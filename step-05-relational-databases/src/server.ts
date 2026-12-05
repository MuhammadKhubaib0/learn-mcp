// The MCP server factory: Stockroom's sales assistant, backed by Neon.
//
// Plan (why it is shaped this way):
// 1. Export a FUNCTION, not a server. createMcpHandler calls it once per request,
//    so every request gets a brand-new McpServer and nothing from one caller can
//    leak into another's response.
// 2. Step 05's sales tools only READ. Each runs its fixed SQL through
//    withReadOnlyDb (src/db.ts): a read-only transaction, so even a bug in our
//    SQL can't change data.
// 3. The model never sends SQL. It picks a question from an enum and may pass a
//    date range and a limit; the SQL lives in src/questions.ts, src/compare.ts
//    and src/schema-info.ts, written and reviewed by us. Inputs are STRICT, so
//    an extra field such as "sql" is refused, not silently ignored.
// 4. The company comes from the verified token, through identityOf(ctx)
//    (src/identity.ts), and every query filters on it. No tool takes a company
//    or user ID as input.
// 5. Treat names, descriptions and schemas as prompts. The model sees only that
//    text, so each description says when to use the tool and when to use a
//    sibling instead.
// 6. Answer twice: structuredContent (matching the outputSchema) for programs
//    and widgets, plus a short text for the model. Dates are 'YYYY-MM-DD' text;
//    money comes as exact cents AND rupees, and the text shows rupees.
// 7. Never throw at the model. A database problem returns isError with one
//    clear next step and says nothing was changed; the real error goes to the
//    Worker logs only.
// 8. Set all four annotations on every tool. These are read-only, so hosts can
//    run them without asking.

import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COMPARISONS, compareDesigns } from "./compare";
import { DatabaseError, withReadOnlyDb } from "./db";
import { identityNames, identityOf } from "./identity";
import { MEMBERS_LIMIT, listCompanyMembers } from "./members";
import { QUESTIONS, answerQuestion, type Row } from "./questions";
import { TABLES, describeSchema } from "./schema-info";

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

// Runs one read-only piece of work against Neon and turns failures into a
// clear tool error. The raw error stays in the logs: it may hold internals.
async function fromDatabase<T>(tool: string, work: Parameters<typeof withReadOnlyDb<T>>[1]) {
  try {
    return { ok: true as const, value: await withReadOnlyDb(env.DATABASE_URL, work) };
  } catch (error) {
    console.error(JSON.stringify({ event: "database_error", tool, error: error instanceof Error ? error.message : String(error) }));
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
    name: "learn-mcp-step-05",
    version: "0.5.0",
  });

  server.registerTool(
    "whoami",
    {
      title: "Who am I signed in as",
      description:
        "Shows who this connection acts for: the signed-in user's name and email, the Stockroom company they connected with, and their role in it (admin or member). Use it when the user asks who they are signed in as, which company they're in, or what they may do. Takes no input.",
      inputSchema: strictInput("whoami", {}),
      outputSchema: z.object({
        userId: z.string().describe("The signed-in user's ID."),
        name: z.string().describe("The signed-in user's name."),
        email: z.string().describe("The signed-in user's email."),
        orgId: z.string().describe("The ID of the company this connection acts in."),
        company: z.string().describe("The company's name."),
        role: z.enum(["admin", "member"]).describe("The user's current role in that company."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (_args, ctx) => {
      // From the verified token and the membership table, never from input.
      const me = identityOf(ctx);
      const names = await identityNames(me);
      const result = { userId: me.userId, name: names.name, email: names.email, orgId: me.orgId, company: names.company, role: me.role };
      return {
        structuredContent: result,
        content: [{ type: "text" as const, text: `Signed in as ${names.name} (${names.email}), ${me.role} of ${names.company}.` }],
      };
    },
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
    async ({ table }, ctx) => {
      const me = identityOf(ctx);
      const result = await fromDatabase("describe_schema", (query) => describeSchema(query, me.orgId, table));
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
    },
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
    async ({ question, from, to, limit }, ctx) => {
      if (from && to && from > to) {
        return toolError(`from (${from}) is after to (${to}). Swap them, or leave one out. Nothing was run.`);
      }
      const me = identityOf(ctx);
      const result = await fromDatabase("answer_business_question", (query) =>
        answerQuestion(query, question, { orgId: me.orgId, from: from ?? null, to: to ?? null, limit }));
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
    },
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
    async ({ question }, ctx) => {
      const me = identityOf(ctx);
      const result = await fromDatabase("compare_designs", (query) => compareDesigns(query, question, me.orgId));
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
    },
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
    async (_args, ctx) => {
      const me = identityOf(ctx);
      // The role was read from the membership table for this very request.
      if (me.role !== "admin") {
        return toolError(
          "Not allowed (403): only company admins can list the company's members, and you're a member. Nothing was listed. Ask one of your company's admins if you need this.",
        );
      }
      let page;
      try {
        page = await listCompanyMembers(me.orgId);
      } catch (error) {
        console.error(JSON.stringify({ event: "storage_error", tool: "list_company_members", error: String(error) }));
        return toolError("The member list is not available right now. Nothing was listed. Try again in a minute.");
      }
      const lines = page.members.map((m) => `- ${m.name} <${m.email}>, ${m.role}, joined ${m.joinedAt.slice(0, 10)} (${m.userId})`);
      const more = page.truncated ? `\nOnly the first ${MEMBERS_LIMIT} members are shown.` : "";
      return {
        structuredContent: page,
        content: [{ type: "text" as const, text: `${page.members.length} member(s) in your company:\n${lines.join("\n")}${more}` }],
      };
    },
  );

  return server;
}
