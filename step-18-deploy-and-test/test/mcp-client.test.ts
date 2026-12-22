// The test client itself (offline, no server, no database).
//
// Why this exists (step 18, NOTES.md "Full test suite on the step-18-dev
// branches"): asUser() used to keep the bearer in one module-level variable.
// When Vitest timed out an attempt, that attempt kept running while the retry
// started; whichever asUser() ended first put back a stale token, so the
// retry's confirm call went out as ANOTHER user and the server (correctly)
// refused the confirmation_token. Each asUser() call must keep its own token,
// however its calls overlap with others.
import { describe, expect, it } from "vitest";
import { asUser, bearer } from "./mcp-client";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("asUser keeps each caller's token, even when calls overlap", () => {
  it("an overlapping call that ends first doesn't change the token of one still running", async () => {
    const seen = await asUser("OUTER", async () => {
      // A: like a timed-out attempt still running in the background; it ends first.
      const a = asUser("A", async () => {
        await delay(10);
      });
      // B: like the retry's confirm call; it reads its token after A has ended.
      const b = asUser("B", async () => {
        await delay(50);
        return bearer();
      });
      await a;
      return (await b).authorization;
    });
    expect(seen).toBe("Bearer B");
  });

  it("nested calls see the inner token, and the outer one again afterwards", async () => {
    const seen = await asUser("OUTER", async () => {
      const inner = await asUser("INNER", async () => (await bearer()).authorization);
      return [inner, (await bearer()).authorization];
    });
    expect(seen).toEqual(["Bearer INNER", "Bearer OUTER"]);
  });
});
