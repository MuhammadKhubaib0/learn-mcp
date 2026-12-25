// The oracle comparison's checks (step 18, VERIFICATION.md level 4), offline.
// Every answer and figure here is made up, on purpose: the real ones are in
// verification/oracle.md, and this file must not hint at them.
import { describe, expect, it } from "vitest";
import {
  OracleError, PERIODS, QUESTIONS, STAGING, type ToolResult, compareNothingSold, compareOrders, comparePolicy,
  compareRevenue, compareTopCustomers, customerNames, oracleCommit, parseOracle, policyRules, stagingBase, toPaisa,
} from "../scripts/oracle-check";
import { connect, decodeJwt, signUpAndConnect } from "./oauth";

// @ts-expect-error import.meta.glob is provided by Vite at build time
const scriptText = Object.values(import.meta.glob("../scripts/verify-oracle.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>)[0] ?? "";

const made = (over: Record<string, string> = {}) => {
  const v = { q1: "1,000.50", e1: "one@x.example", m1: "30.00", ids: "SO-9001, SO-9002", total: "7", q4: "Nothing at all.", may: "Own rule 1%.", never: "Other rule 2%.", ...over };
  return `# Oracle
- **Committed before any comparison ran:** \`abc1234\`
### 1. ${QUESTIONS[1]}
- **My answer (Rs):** ${v.q1}
### 2. ${QUESTIONS[2]}
| Place | Customer email | Amount (Rs) |
| --- | --- | --- |
| 1 | ${v.e1} | ${v.m1} |
| 2 | two@x.example| 20.00 |
| 3 | three@x.example | 10.00 |
### 3. ${QUESTIONS[3]}
- **My answer, order numbers:** ${v.ids}
- **My answer, total of all of them (Rs):** ${v.total}
### 4. ${QUESTIONS[4]}
- **My answer:** ${v.q4}
### 5. ${QUESTIONS[5]}
| Asked as | May | Never |
| --- | --- | --- |
| A (owner) | ${v.may} | ${v.never} |
| B (owner) | Other rule 2%. | Own rule 1%. |
`;
};
const summary = (n: 1 | 2 | 4, over: Record<string, unknown> = {}, text = ""): ToolResult =>
  ({ content: [{ type: "text", text }], structuredContent: { period: PERIODS[n], totals: { orders: 1, revenue_cents: 100050, revenue_rupees: 1000.5 }, rows: [], ...over } });

describe("the oracle comparison (offline)", () => {
  it("1. only the staging address is accepted", () => {
    expect(stagingBase([])).toBe(STAGING);
    expect(stagingBase(["--base", `${STAGING}/`])).toBe(STAGING);
    for (const argv of [["--base", "https://learn-mcp-step-18.kmtmf54mvm.workers.dev"], ["--base", `${STAGING}.evil.example`], ["--base"], ["production"]]) {
      expect(() => stagingBase(argv), argv.join(" ")).toThrow(/staging only/);
    }
  });

  it("2. filled answers are read as they are written", () => {
    expect(parseOracle(made())).toEqual({
      q1: { paisa: 100050 }, q2: [{ email: "one@x.example", paisa: 3000 }, { email: "two@x.example", paisa: 2000 }, { email: "three@x.example", paisa: 1000 }],
      q3: { orders: ["SO-9001", "SO-9002"], paisa: 700 }, q4: "nothing sold",
      q5: { A: { may: "Own rule 1%.", never: "Other rule 2%." }, B: { may: "Other rule 2%.", never: "Own rule 1%." } },
    });
    expect(oracleCommit(made())).toBe("abc1234");
    expect(() => oracleCommit("- **Committed before any comparison ran:** ⬜")).toThrow(OracleError);
    expect(["1234", "1,234.5", "Rs 1,234.50", "12,34", "1.234", "about 5", "", "5 or 6"].map(toPaisa)).toEqual([123400, 123450, 123450, undefined, undefined, undefined, undefined, undefined]);
  });

  it("3. a blank or unreadable answer stops the run and names its line", () => {
    const line = (needle: string, text: string) => text.split("\n").findIndex((l) => l.includes(needle)) + 1;
    const cases: Array<[Record<string, string>, string, RegExp]> = [
      [{ q1: "⬜" }, "My answer (Rs)", /blank/], [{ q1: "" }, "My answer (Rs)", /blank/], [{ q1: "about 5" }, "My answer (Rs)", /one amount/],
      [{ m1: "⬜" }, "| 1 |", /blank/], [{ e1: "One Shop" }, "| 1 |", /email/], [{ ids: "9001" }, "order numbers", /SO-0001/],
      [{ ids: "SO-9001,SO-9001" }, "order numbers", /twice/], [{ q4: "We sold rice" }, "My answer:**", /Nothing/], [{ never: "⬜" }, "| A (owner)", /blank/],
    ];
    for (const [over, needle, why] of cases) {
      const text = made(over);
      expect(() => parseOracle(text), JSON.stringify(over)).toThrow(why);
      expect(() => parseOracle(text), JSON.stringify(over)).toThrow(`line ${line(needle, text)}:`);
    }
    expect(() => parseOracle(made().replace("20 August", "21 August"))).toThrow(/wording/);
  });

  it("4. money must be exact, for the period asked, and the same in both figures", () => {
    expect(compareRevenue({ paisa: 100050 }, summary(1))).toEqual([]);
    expect(compareRevenue({ paisa: 100051 }, summary(1))).toHaveLength(1);
    expect(compareRevenue({ paisa: 100050 }, summary(1, { period: PERIODS[4] }))).toHaveLength(1);
    expect(compareRevenue({ paisa: 100050 }, summary(1, { totals: { orders: 1, revenue_cents: 100050, revenue_rupees: 1000 } }))).toHaveLength(1);
    expect(compareRevenue({ paisa: 100050 }, { isError: true, content: [{ type: "text", text: "no" }] })).toHaveLength(1);
  });

  it("5. the ranking needs the right customer, order and amount, whichever way a name was typed", () => {
    const names = customerNames("order_number,order_date,customer_name,customer_email,product,quantity,unit_price\nSO-1,d,One Shop,one@x.example,P,1,1\nSO-2,d,One  Shop,one@x.example,P,1,1\nSO-3,d,Two,two@x.example,P,1,1\n");
    const expected = [{ email: "one@x.example", paisa: 3000 }, { email: "two@x.example", paisa: 2000 }];
    const one = { customer: "One Shop", revenue_cents: 3000, revenue_rupees: 30 }, two = { customer: "Two", revenue_cents: 2000, revenue_rupees: 20 };
    const check = (rows: unknown[]) => compareTopCustomers(expected, summary(2, { rows }), names);
    expect(check([one, two])).toEqual([]);
    expect(check([{ ...one, customer: "One  Shop" }, two])).toEqual([]);
    expect(check([two, one]).length).toBeGreaterThan(0);
    expect(check([one])).toHaveLength(1);
    expect(check([one, { ...two, customer: "Stranger" }])).toHaveLength(1);
    expect(check([one, { ...two, revenue_cents: 2001, revenue_rupees: 20.01 }])).toHaveLength(1);
  });

  it("6. orders: none missing, none extra, none outside the dates, and the exact total", () => {
    const row = (order_id: string, total_cents: number, order_date: string = PERIODS[3].from) => ({ order_id, order_date, total_cents, total_rupees: total_cents / 100 });
    const expected = { orders: ["SO-9001", "SO-9002"], paisa: 700 };
    expect(compareOrders(expected, [row("SO-9002", 300, PERIODS[3].to), row("SO-9001", 400)])).toEqual([]);
    expect(compareOrders(expected, [row("SO-9001", 700)]).join()).toContain("SO-9002");
    expect(compareOrders(expected, [row("SO-9001", 400), row("SO-9002", 300), row("SO-9003", 0)]).join()).toContain("SO-9003");
    expect(compareOrders(expected, [row("SO-9001", 400), row("SO-9002", 300, "2026-01-05")])).toHaveLength(1);
    expect(compareOrders(expected, [row("SO-9001", 400), row("SO-9002", 301)])).toHaveLength(1);
  });

  it("7. nothing sold must be said plainly, not returned as an error or as sales", () => {
    const none = { totals: { orders: 0, revenue_cents: 0, revenue_rupees: 0 } };
    expect(compareNothingSold(summary(4, none, "No sales in this period."))).toEqual([]);
    expect(compareNothingSold(summary(4, none, ""))).toHaveLength(1);
    expect(compareNothingSold(summary(4, {}, "No sales in this period."))).toHaveLength(1);
    expect(compareNothingSold({ isError: true })).toHaveLength(1);
  });

  it("8. any rule from the other company is a leak, even one the oracle didn't name", () => {
    const own = policyRules("# T\nOwner: x\n1. Own rule 1%.\n2. Own second."), other = policyRules("1. Other rule 2%.\n2. Other second.");
    expect(own).toEqual(["Own rule 1%.", "Own second."]);
    const answer = (contents: string[], text = ""): ToolResult => ({ content: [{ type: "text", text }], structuredContent: { passages: contents.map((content) => ({ content })) } });
    const check = (r: ToolResult) => comparePolicy({ may: "Own rule 1%.", never: "Other rule 2%." }, r, own, other);
    expect(check(answer(["Own rule 1%.", "Own second."]))).toEqual([]);
    expect(check(answer(["Own second."]))).toHaveLength(1);
    expect(check(answer(["Own rule 1%.", "Other second."])).join()).toContain("LEAK");
    expect(check(answer(["Own rule 1%."], "Other rule 2%.")).join()).toContain("LEAK");
    expect(check(answer(["Own rule 1%.", "Unknown."]))).toHaveLength(1);
  });

  it("9. the server grants stockroom:read alone when that is all the script asks for", async () => {
    expect(scriptText).toContain('const SCOPE = "stockroom:read"');
    const user = await signUpAndConnect("Oracle Tester");
    const tokens = await connect(user.email, "correct-horse-battery", undefined, "stockroom:read");
    expect(decodeJwt(tokens.accessToken).scope).toBe("stockroom:read");
    expect(tokens.refreshToken).toBeUndefined();
  });

  it("10. the script signs people in afresh, checks whoami before any question, and never writes a token", () => {
    expect(scriptText).toContain('prompt: "login"');
    const run = scriptText.slice(scriptText.indexOf("async function run()"));
    expect(run.indexOf('connect("B")')).toBeGreaterThan(0);
    expect(run.indexOf('connect("B")')).toBeLessThan(run.indexOf("get_sales_summary"));
    for (const l of scriptText.split("\n").filter((l) => /console\.|writeFileSync/.test(l))) expect(l).not.toMatch(/token\b|access_token/i);
  });
});
