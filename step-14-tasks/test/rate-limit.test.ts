// Step 11, README prompt 5: the write rate limit through /mcp. A LIVE test:
// every /mcp request looks up the company's tier in Neon (routeFor, in
// resolveTenant), so without the dev databases (.dev.vars) it skips, like the
// other /mcp tests. The limit itself is also proven with no database, in
// test/user-state.test.ts (which CI runs).
//
// What it proves:
// 1. WRITE_TOOLS is exactly the tools whose readOnlyHint is false, so every
//    write tool is limited and no read tool is.
// 2. 21 simultaneous write calls from one person: 20 run, 1 gets the
//    recoverable rate-limit error with retry_after_seconds, and its log line
//    says "limited". Read tools still work at the limit, and another person
//    is not affected.
// 3. Step 14: tasks/update and tasks/cancel take a write slot too (they are
//    WRITE_TASK_METHODS), and tasks/get doesn't. 21 simultaneous tasks/cancel
//    calls: 20 run (each answers "Task not found", since the IDs are random),
//    1 gets the rate-limit error (-32029) with retry_after_seconds.
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { TASKS_CAPS, asUser, callTool, modernCall, modernRaw } from "./mcp-client";
import { signUpAndConnect } from "./oauth";
import { ownerLive } from "./owner-db";
import { WRITE_TASK_METHODS, WRITE_TOOLS } from "../src/server";
import { WRITE_LIMIT } from "../src/user-state";

afterEach(() => vi.restoreAllMocks());

describe.skipIf(!ownerLive)("the write rate limit through /mcp (step 11, live)", { retry: LIVE_RETRY }, () => {
  it("WRITE_TOOLS is exactly the tools whose readOnlyHint is false", async () => {
    const me = await signUpAndConnect("Lists Tools");
    const listed = (await asUser(me.accessToken, () => modernCall(1, "tools/list"))) as {
      result: { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> };
    };
    for (const tool of listed.result.tools) {
      // Every tool says whether it writes; a missing hint would be read as "may write".
      expect(typeof tool.annotations?.readOnlyHint, `${tool.name} sets readOnlyHint`).toBe("boolean");
    }
    const writers = listed.result.tools.filter((t) => t.annotations!.readOnlyHint === false).map((t) => t.name).sort();
    expect(writers).toEqual([...WRITE_TOOLS].sort());
  });

  it("21 simultaneous write calls: 20 run, 1 is refused with retry_after_seconds; reads still work; others aren't affected", async () => {
    const me = await signUpAndConnect("Calls Too Fast");
    const other = await signUpAndConnect("Calls Calmly");
    const log = vi.spyOn(console, "log");

    // clear_draft is a write tool that needs no database: all 21 sent at once.
    const results = await asUser(me.accessToken, () =>
      Promise.all(Array.from({ length: WRITE_LIMIT + 1 }, (_, i) => callTool("clear_draft", {}, i + 1))));
    const ran = results.filter((r) => !r.isError);
    const limited = results.filter((r) => r.isError);
    expect(ran).toHaveLength(WRITE_LIMIT);
    expect(limited).toHaveLength(1);
    const text = limited[0]!.content[0]!.text;
    expect(text).toMatch(new RegExp(`^Rate limit: you can make at most ${WRITE_LIMIT} changes`));
    expect(text).toMatch(/This call did nothing\./);
    const wait = Number(/retry_after_seconds: (\d+)/.exec(text)?.[1]);
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(60);
    expect(text).toContain(`Try again in ${wait} seconds`);

    // One log line per call; exactly one says "limited".
    const outcomes = log.mock.calls
      .map((c) => String(c[0]))
      .filter((line) => line.includes('"event":"tool_call"') && line.includes('"tool":"clear_draft"') && line.includes(me.userId))
      .map((line) => (JSON.parse(line) as { outcome: string }).outcome);
    expect(outcomes.filter((o) => o === "limited")).toHaveLength(1);
    expect(outcomes.filter((o) => o === "ok")).toHaveLength(WRITE_LIMIT);

    // At the limit: a read tool still works, and another write is still refused.
    const view = await asUser(me.accessToken, () => callTool("view_draft"));
    expect(view.isError, JSON.stringify(view)).toBeFalsy();
    expect((await asUser(me.accessToken, () => callTool("clear_draft"))).content[0]!.text).toMatch(/^Rate limit/);

    // Someone else, at the same moment, is not limited.
    const theirs = await asUser(other.accessToken, () => callTool("clear_draft"));
    expect(theirs.isError, JSON.stringify(theirs)).toBeFalsy();
  }, 60_000);

  it("tasks/update and tasks/cancel take write slots; tasks/get doesn't", async () => {
    expect([...WRITE_TASK_METHODS].sort()).toEqual(["tasks/cancel", "tasks/update"]);
    const me = await signUpAndConnect("Cancels Too Fast");
    const NOT_FOUND = { code: -32602, message: "Failed to retrieve task: Task not found" };

    const results = await asUser(me.accessToken, () =>
      Promise.all(Array.from({ length: WRITE_LIMIT + 1 }, (_, i) =>
        modernRaw(i + 1, "tasks/cancel", { taskId: crypto.randomUUID() }, TASKS_CAPS))));
    const errors = results.map((r) => r.body.error);
    expect(errors.filter((e) => e?.code === -32602)).toHaveLength(WRITE_LIMIT);
    const limited = errors.filter((e) => e?.code === -32029);
    expect(limited, JSON.stringify(errors)).toHaveLength(1);
    expect(limited[0]!.message).toMatch(new RegExp(`^Rate limit: you can make at most ${WRITE_LIMIT} changes`));
    const wait = (limited[0]!.data as { retry_after_seconds: number }).retry_after_seconds;
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(60);

    // At the limit: tasks/update is refused too, and tasks/get (a read) still answers.
    const update = await asUser(me.accessToken, () =>
      modernRaw(30, "tasks/update", { taskId: crypto.randomUUID(), inputResponses: {} }, TASKS_CAPS));
    expect(update.body.error?.code, JSON.stringify(update.body)).toBe(-32029);
    const get = await asUser(me.accessToken, () => modernRaw(31, "tasks/get", { taskId: crypto.randomUUID() }, TASKS_CAPS));
    expect(get.body.error).toEqual(NOT_FOUND);
  }, 60_000);
});
