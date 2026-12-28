// Risk R12: no secret appears in code, logs, errors or tool results.
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool } from "./mcp-client";
import { signUpAndConnect, uniqueEmail } from "./oauth";

const e = env as unknown as Record<string, string | undefined>;
const passwordOf = (u?: string) => { try { return u ? decodeURIComponent(new URL(u).password) : ""; } catch { return ""; } };
/** The real secret values this test environment holds. Any of them in output is a leak. */
const SECRETS = [
  e.BETTER_AUTH_SECRET, e.REQUEST_STATE_SECRET,
  passwordOf(e.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE),
  passwordOf(e.MIGRATION_DATABASE_URL),
].filter((s): s is string => typeof s === "string" && s.length >= 12);
/** Shapes of secrets, whatever their value. */
const PATTERNS = [
  // a connection string with a real-looking password (placeholders such as pw, none or PASSWORD aren't)
  /postgres(ql)?:\/\/[^:\s/]+:(?!(pw|none|PASSWORD|password)@)[^@\s]+@/i,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/,          // an access token
  /(secret|password|api[_-]?key)["']?\s*[:=]\s*["']?[A-Za-z0-9+/_=-]{24,}/i, // a key=value secret
];
const leaksIn = (text: string, extra: string[] = []) => [
  ...[...SECRETS, ...extra].filter((s) => text.includes(s)).map((s) => `value ${s.slice(0, 4)}…`),
  ...PATTERNS.filter((p) => p.test(text)).map((p) => `pattern ${p.source.slice(0, 30)}`),
];

const live = /^postgres(ql)?:\/\//.test(e.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");

describe("secrets in the code (static)", () => {
  it("1. no file in src, test, scripts, db or the config holds a secret's value or shape", () => {
    // @ts-expect-error import.meta.glob is provided by Vite at build time
    const files = import.meta.glob(["../src/**/*.ts", "../test/**/*.ts", "../scripts/**/*.ts", "../db/**/*.sql", "../*.ts", "../package.json"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(files).length).toBeGreaterThan(40);
    const found: string[] = [];
    for (const [file, text] of Object.entries(files)) {
      if (file.endsWith(".generated.ts")) continue;
      // vitest.config.ts holds the TEST-ONLY auth and sealing keys on purpose (never used anywhere real).
      const testOnly = file.endsWith("vitest.config.ts") ? [e.BETTER_AUTH_SECRET, e.REQUEST_STATE_SECRET] : [];
      let scanned = text;
      for (const t of testOnly) if (t) scanned = scanned.replaceAll(t, "");
      for (const leak of leaksIn(scanned)) {
        // This test file and the test config name the patterns and test-only values, which aren't secrets.
        if (file.endsWith("secrets.test.ts") && leak.startsWith("pattern")) continue;
        found.push(`${file}: ${leak}`);
      }
    }
    expect(found).toEqual([]);
  });
});

describe.skipIf(!live)("secrets in logs, errors and tool results (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  afterEach(() => vi.restoreAllMocks());

  it("2. a session that uses every secret leaves none of them in any log line or response", async () => {
    const lines: string[] = [];
    for (const level of ["log", "error", "warn", "info"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
    }
    const me = await signUpAndConnect("Secret Scan");                         // BETTER_AUTH_SECRET (signing)
    const args = { email: uniqueEmail() };
    const first = await asUser(me.accessToken, () => callTool("invite_member", args)); // REQUEST_STATE_SECRET (sealing)
    const token = first.content[0]!.text.match(/confirmation_token: (\S+)/)![1]!;
    const responses = [
      first,
      await asUser(me.accessToken, () => callTool("invite_member", { ...args, confirmation_token: token })), // the connector password (Neon)
      await asUser(me.accessToken, () => callTool("invite_member", { ...args, confirmation_token: "v1.tampered.x" })), // an error path
      await asUser(me.accessToken, () => callTool("get_audit_log")),
    ];
    expect(responses[1]!.isError, JSON.stringify(responses[1])).toBeFalsy();
    // The invitation link's secret is for the manager's answer only, never a log line.
    const link = (responses[1]!.structuredContent as { invitation: { accept_url: string } }).invitation.accept_url;
    expect(lines.join("\n")).not.toContain(link.split("#")[1]!);

    const output = [...lines, ...responses.map((r) => JSON.stringify(r))].join("\n");
    expect(lines.length).toBeGreaterThan(3);
    expect(leaksIn(output, [me.accessToken])).toEqual([]);
  });
});
