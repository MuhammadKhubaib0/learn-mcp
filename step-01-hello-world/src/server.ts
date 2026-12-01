// The MCP server factory.
//
// Plan (why it is shaped this way):
// 1. Export a FUNCTION, not a server. createMcpHandler calls it once per request,
//    so every request gets a brand-new McpServer and nothing from one caller can
//    leak into another's response.
// 2. Build the server and register the tools inside the function. Registration is
//    cheap, and doing it here keeps all per-request objects local.
// 3. Return the server. The handler answers this one request with it, then it is
//    garbage-collected. Anything that must outlive a request belongs in a store
//    (KV, D1, Neon, a Durable Object), never in a module-level variable.

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// True if the runtime knows this IANA time zone. Intl throws a RangeError for
// unknown zones, which is the most reliable check (no hard-coded list to go stale).
function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function createServer(): McpServer {
  const server = new McpServer({
    // The name clients show for this server.
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  // greet: the smallest useful tool. Names, descriptions and schemas are read by
  // the model, so they say exactly when to call the tool and what comes back.
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a short, friendly greeting for a person by name. Use this when the user asks to greet or say hello to someone.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The person's name to greet, for example \"Ayesha\". 1 to 100 characters."),
      }),
      outputSchema: z.object({
        greeting: z.string().describe("The greeting text."),
      }),
      // Reads nothing and changes nothing outside this server.
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const output = { greeting: `Hello, ${name}! Welcome to Stockroom's MCP server.` };
      // Structured content for programs, plus a short text summary for the model.
      return {
        content: [{ type: "text", text: output.greeting }],
        structuredContent: output,
      };
    },
  );

  // get_time: shows an optional input with a default, and a recoverable error.
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time. Pass an IANA time zone (for example \"Asia/Karachi\" or \"America/New_York\") to get local time there; leave it out for UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          // Cheap shape check first; the real check against the runtime's zone list is below.
          .regex(/^[A-Za-z0-9_+\-/]+$/, "Use an IANA time zone name such as Europe/London.")
          .optional()
          .describe(
            "IANA time zone name, for example \"Asia/Karachi\", \"Europe/London\" or \"UTC\". Optional; defaults to UTC.",
          ),
      }),
      outputSchema: z.object({
        timezone: z.string().describe("The time zone used."),
        local: z.string().describe("Human-readable local date and time in that zone."),
        utcOffset: z.string().describe('Offset from UTC, for example "GMT+05:00".'),
        iso: z.string().describe("The same instant in UTC, ISO 8601."),
      }),
      // The answer changes every call, so it is not idempotent, but it changes nothing.
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const timeZone = timezone ?? "UTC";

      // A recoverable error the model can fix by retrying, instead of a thrown exception.
      if (!isValidTimeZone(timeZone)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone "${timeZone}". Use an IANA name such as "Asia/Karachi", "Europe/London" or "America/New_York", or leave it out for UTC.`,
            },
          ],
        };
      }

      const now = new Date();
      const local = new Intl.DateTimeFormat("en-US", {
        timeZone,
        dateStyle: "full",
        timeStyle: "long",
      }).format(now);
      const utcOffset =
        new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
          .formatToParts(now)
          .find((part) => part.type === "timeZoneName")?.value ?? "GMT";

      const output = { timezone: timeZone, local, utcOffset, iso: now.toISOString() };
      return {
        content: [{ type: "text", text: `Current time in ${timeZone}: ${local}.` }],
        structuredContent: output,
      };
    },
  );

  return server;
}
