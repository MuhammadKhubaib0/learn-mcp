// The error types and spans (offline).
//
// errorTypeOf turns anything thrown into one fixed label for the logs and
// spans; these pin the mapping, that the label rides on a tool result without
// ever reaching the model, and that a span helper with no tracing still runs
// the work and passes its errors on.

import { describe, expect, it } from "vitest";
import { DatabaseError, DatabaseUnreachableError } from "../src/db";
import { InputError } from "../src/errors";
import { ERROR_TYPE, errorTypeOf, errorTypeOfResult, span, withErrorType } from "../src/observe";

describe("observability helpers (offline)", () => {
  it("1. maps what was thrown to a fixed error type", () => {
    expect(errorTypeOf(new InputError("No product P9 in your company."))).toBe("input");
    expect(errorTypeOf(new DatabaseUnreachableError("Could not reach the business database."))).toBe("database_unreachable");
    expect(errorTypeOf(new DatabaseError("No company is set for this request."))).toBe("database_error");
    expect(errorTypeOf(Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }))).toBe("timeout");
    expect(errorTypeOf(Object.assign(new Error("duplicate key"), { code: "23505" }))).toBe("database_error");
    expect(errorTypeOf(new TypeError("x is undefined"))).toBe("internal");
    expect(errorTypeOf("a string")).toBe("internal");
    expect(errorTypeOf(null)).toBe("internal");
  });

  it("2. the error type rides on a tool result but is never serialized to the model", () => {
    const result = withErrorType({ content: [{ type: "text", text: "Nothing was changed." }], isError: true }, "database_unreachable");
    expect(errorTypeOfResult(result)).toBe("database_unreachable");
    expect(JSON.stringify(result)).not.toContain("database_unreachable");
    expect(Object.keys(result)).not.toContain(String(ERROR_TYPE));
    expect(errorTypeOfResult({ content: [] })).toBeUndefined();
  });

  it("3. span() runs the work, returns its value and passes its error on, traced or not", async () => {
    await expect(span("test.ok", { orgId: "o", rows: 2 }, async () => 42)).resolves.toBe(42);
    await expect(span("test.fail", { orgId: "o" }, async () => { throw new InputError("bad"); })).rejects.toBeInstanceOf(InputError);
  });
});
