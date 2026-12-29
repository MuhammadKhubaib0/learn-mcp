// Starter prompts, the way step 3 built them: ready-made requests that a PERSON
// picks from their app's menu, for new staff who don't know what to ask.
//
// Each has the same request as a plain sentence (`ask`). get_started shows those,
// because some apps have no prompt menu (ChatGPT had none in my step 3 test).
// All four are things that staff may do. A prompt gives no rights: it is only text
// the person sends, and every tool still checks the role.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

type Starter = { name: string; title: string; description: string; ask: string; text: string; details?: string };

export const STARTERS: readonly Starter[] = [
  {
    name: "weekly_stock_check", title: "Weekly stock check",
    description: "Goes through what is running low and what to order, step by step, with your company's own review notes.",
    ask: "Do the weekly stock check: what should we reorder?",
    text: "Do our weekly reorder review. Start with review_reorders and follow the review steps it returns, or the weekly-reorder-review skill if you have it. Explain why each supplier's order is needed now. Save nothing until I say yes.",
  },
  {
    name: "record_delivery", title: "Record a delivery",
    description: "Records goods that came in, and links them to their purchase order if there is one.",
    ask: "24 boxes of tea came in.",
    text: "I want to record a delivery with record_movement. If I haven't said what came in, how many, or whether it belongs to a purchase order, ask me first. Then record each product once and tell me the new stock.",
    details: "What came in, in your own words, such as: 24 boxes of tea for PO-0001",
  },
  {
    name: "enter_first_count", title: "Enter our first stock count",
    description: "Enters the first count of a product, from counting the shelf.",
    ask: "We counted the sugar for the first time: 80 bags.",
    text: "I want to enter first stock counts. Use list_stock to show me which products aren't counted yet, unless I've said what I counted. Then save each count with record_movement, as an opening count. Use only numbers I give you.",
    details: "What you counted, such as: sugar 80 bags, tea 24 boxes",
  },
  {
    name: "prepare_order", title: "Prepare an order",
    description: "Prepares a purchase order for one supplier. A manager approves it afterwards.",
    ask: "Make a purchase order for rice.",
    text: "I want to prepare a purchase order. Use review_reorders for the suggested quantities. Show me the supplier, the products, the packs and the total, and save the order only after I say yes. A manager approves it afterwards.",
    details: "What to order, such as: rice from Indus Grains",
  },
];

export function registerPrompts(server: McpServer): void {
  for (const s of STARTERS) {
    const message = (details?: string) => ({
      description: s.title,
      messages: [{ role: "user" as const, content: { type: "text" as const, text: details ? `${s.text}\n\nDetails: ${JSON.stringify(details)}` : s.text } }],
    });
    const about = { title: s.title, description: s.description };
    if (s.details === undefined) server.registerPrompt(s.name, about, () => message());
    else {
      server.registerPrompt(s.name, { ...about, argsSchema: z.object({ details: z.string().trim().max(300).optional().describe(s.details) }) },
        ({ details }) => message(details));
    }
  }
}
