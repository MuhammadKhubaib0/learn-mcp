// Step 15, prompt 3: the two event definitions (offline, no database).
import { describe, expect, it } from "vitest";
import { DELIVERY_MODES, EVENT_NAMES, checkEventData, eventDefinitions, isEventName } from "../src/events";

describe("event definitions (offline)", () => {
  it("1. lists exactly order.created and sales.threshold_reached, poll and webhook only, with schemas", () => {
    const defs = eventDefinitions();
    expect(defs.map((d) => d.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const d of defs) {
      expect(d.delivery).toEqual([...DELIVERY_MODES]);
      expect(d.delivery).not.toContain("push");
      expect(d.description.length).toBeGreaterThan(40);
      expect(d.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(d.payloadSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
    // Built once per isolate.
    expect(eventDefinitions()).toBe(defs);
  });

  it("2. order.created carries IDs and numbers only: extra fields such as a phone or address are refused", () => {
    const ok = { order_id: "SO-0142", order_date: "2026-12-12", total_rupees: 15000, customer_name: "Madina Store" };
    expect(checkEventData("order.created", ok)).toEqual(ok);
    expect(() => checkEventData("order.created", { ...ok, phone: "0300-0000000" })).toThrow();
    expect(() => checkEventData("order.created", { ...ok, address: "1 Mall Road" })).toThrow();
    expect(() => checkEventData("order.created", { ...ok, total_rupees: -1 })).toThrow();
    expect(() => checkEventData("order.created", { ...ok, order_date: "12/12/2026" })).toThrow();
  });

  it("3. sales.threshold_reached needs a real month and non-negative amounts, nothing else", () => {
    const ok = { month: "2026-12", total_rupees: 520000, threshold_rupees: 500000 };
    expect(checkEventData("sales.threshold_reached", ok)).toEqual(ok);
    expect(() => checkEventData("sales.threshold_reached", { ...ok, month: "2026-13" })).toThrow();
    expect(() => checkEventData("sales.threshold_reached", { ...ok, orgId: "someone-else" })).toThrow();
  });

  it("4. only the two names are events", () => {
    for (const n of EVENT_NAMES) expect(isEventName(n)).toBe(true);
    for (const n of ["order.deleted", "", null, "ORDER.CREATED"]) expect(isEventName(n)).toBe(false);
  });
});
