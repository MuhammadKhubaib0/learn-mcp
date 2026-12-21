// Step 16, prompt 5 (risk R9): every string a tool accepts has a bound.
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createServer } from "../src/server";

type Schema = Record<string, unknown>;

/** Every string field, with why it's bounded (or "UNBOUNDED"). */
function strings(prefix: string, s: Schema, out: Array<[string, string]>) {
  if (s.anyOf) for (const v of s.anyOf as Schema[]) strings(prefix, v, out);
  if (s.type === "object" && s.properties) for (const [k, v] of Object.entries(s.properties as Record<string, Schema>)) strings(prefix ? `${prefix}.${k}` : k, v, out);
  if (s.type === "array" && s.items) strings(`${prefix}[]`, s.items as Schema, out);
  if (s.type !== "string") return;
  const pattern = typeof s.pattern === "string" ? s.pattern : "";
  const why = typeof s.maxLength === "number" ? `max ${s.maxLength}`
    : Array.isArray(s.enum) ? "enum"
    : pattern.startsWith("^") && pattern.endsWith("$") && !/[*+]|\{\d+,\}/.test(pattern) ? "anchored pattern"
    : "UNBOUNDED";
  out.push([prefix, why]);
}

describe("tool inputs (offline)", () => {
  it("1. every string field of every tool has a length limit, an enum, or an anchored fixed-length pattern", () => {
    const tools = (createServer() as unknown as { _registeredTools: Record<string, { inputSchema?: z.ZodType }> })._registeredTools;
    const unbounded: string[] = [];
    let count = 0;
    for (const [name, tool] of Object.entries(tools)) {
      if (!tool.inputSchema) continue;
      const out: Array<[string, string]> = [];
      strings("", z.toJSONSchema(tool.inputSchema) as Schema, out);
      count += out.length;
      for (const [field, why] of out) if (why === "UNBOUNDED") unbounded.push(`${name}.${field}`);
    }
    expect(count).toBeGreaterThan(30);
    expect(unbounded, "string inputs with no bound").toEqual([]);
  });

  it("2. every array field has a maximum number of items", () => {
    const tools = (createServer() as unknown as { _registeredTools: Record<string, { inputSchema?: z.ZodType }> })._registeredTools;
    const open: string[] = [];
    const walk = (p: string, s: Schema) => {
      if (s.type === "object" && s.properties) for (const [k, v] of Object.entries(s.properties as Record<string, Schema>)) walk(`${p}.${k}`, v);
      if (s.anyOf) for (const v of s.anyOf as Schema[]) walk(p, v);
      if (s.type === "array") { if (typeof s.maxItems !== "number") open.push(p); walk(`${p}[]`, s.items as Schema); }
    };
    for (const [name, tool] of Object.entries(tools)) if (tool.inputSchema) walk(name, z.toJSONSchema(tool.inputSchema) as Schema);
    expect(open, "arrays with no maxItems").toEqual([]);
  });

  it("3. no tool takes a company, tenant, organization or user ID as input (only_mine means 'me, from the token')", () => {
    const tools = (createServer() as unknown as { _registeredTools: Record<string, { inputSchema?: z.ZodType }> })._registeredTools;
    const bad: string[] = [];
    for (const [name, tool] of Object.entries(tools)) {
      if (!tool.inputSchema) continue;
      const props = (z.toJSONSchema(tool.inputSchema) as { properties?: Record<string, unknown> }).properties ?? {};
      for (const field of Object.keys(props)) if (/org|company|tenant|user|owner|member_?id/i.test(field)) bad.push(`${name}.${field}`);
    }
    expect(bad).toEqual([]);
    expect(Object.keys((z.toJSONSchema(tools.get_audit_log!.inputSchema!) as { properties: Record<string, unknown> }).properties).sort())
      .toEqual(["cursor", "from", "only_mine", "outcome", "to", "tool"]);
  });
});
