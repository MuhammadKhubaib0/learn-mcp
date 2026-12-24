// The rollback helper's checks (step 18, prompt 6), offline: nothing reaches
// Cloudflare. scripts/rollback.ts uses the same functions.
import { describe, expect, it } from "vitest";
import { SPAWN_OPTIONS, USAGE, WORKERS, cfArgs, parseRollbackArgs } from "../scripts/rollback-args";

// The config as text: importing it would run its mode guard. Vite provides
// import.meta.glob (as in tokens.test.ts); the tsconfig lacks its client types.
// @ts-expect-error import.meta.glob is provided by Vite at build time
const configText = Object.values(import.meta.glob("../cloudflare.config.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>)[0] ?? "";

const V1 = "bfcc1778-7fde-458e-a7f2-b306b387f013";
const V2 = "1b4e8d45-5f1d-406f-af7f-65ff4d34d8b9";

describe("the rollback helper (offline)", () => {
  it("1. a staging rollback sends 100% to one version of the staging Worker", () => {
    const plan = parseRollbackArgs(["--mode", "staging", "--to", V1]);
    expect(plan).toEqual({ mode: "staging", worker: "learn-mcp-step-18-staging", versions: [{ version_id: V1, percentage: 100 }], dryRun: false, profile: "step16" });
  });

  it("2. production is refused without --yes-production, and allowed with it", () => {
    expect(() => parseRollbackArgs(["--mode", "production", "--to", V1])).toThrow(/--yes-production/);
    expect(parseRollbackArgs(["--mode", "production", "--to", V1, "--yes-production"]).worker).toBe("learn-mcp-step-18");
  });

  it("3. bad input is refused with a reason", () => {
    const bad: Array<[string[], RegExp]> = [
      [["--to", V1], /--mode must be/],
      [["--mode", "dev", "--to", V1], /--mode must be/],
      [["--mode", "staging"], /full version UUID/],
      [["--mode", "staging", "--to", "bfcc1778"], /full version UUID/],
      [["--mode", "staging", "--to", V1, "--percent", "90"], /both --percent and --with/],
      [["--mode", "staging", "--to", V1, "--percent", "100", "--with", V2], /1 to 99/],
      [["--mode", "staging", "--to", V1, "--percent", "9.5", "--with", V2], /1 to 99/],
      [["--mode", "staging", "--to", V1, "--percent", "90", "--with", V1], /different versions/],
      [["--mode", "staging", "--to", V1, "--worker", "learn-mcp-step-18"], /Unknown option --worker/],
      [["--mode", "--to", V1], /--mode needs a value/],
    ];
    for (const [argv, reason] of bad) expect(() => parseRollbackArgs(argv), argv.join(" ")).toThrow(reason);
    expect(USAGE).toContain("--yes-production");
  });

  it("4. a split gives --to its share and --with the rest, adding up to 100", () => {
    const plan = parseRollbackArgs(["--mode", "staging", "--to", V2, "--percent", "90", "--with", V1, "--dry-run"]);
    expect(plan.versions).toEqual([{ version_id: V2, percentage: 90 }, { version_id: V1, percentage: 10 }]);
    expect(plan.versions.reduce((n, v) => n + v.percentage, 0)).toBe(100);
    expect(plan.dryRun).toBe(true);
  });

  it("5. the cf arguments pass the versions as inline JSON, without a shell, and keep the mode and the dry run", () => {
    const plan = parseRollbackArgs(["--mode", "staging", "--to", V1, "--dry-run"]);
    expect(cfArgs(plan)).toEqual([
      "workers", "deployments", "create", "--worker", "learn-mcp-step-18-staging", "--strategy", "percentage",
      "--versions", `[{"version_id":"${V1}","percentage":100}]`, "--mode", "staging", "--profile", "step16", "--dry-run",
    ]);
    expect(SPAWN_OPTIONS.shell).toBe(false);
  });

  it("6. the Worker names match cloudflare.config.ts", () => {
    expect(configText.length).toBeGreaterThan(0);
    expect(configText).toContain(`worker: "${WORKERS.production}",`);
    expect(configText).toContain(`worker: "${WORKERS.staging}",`);
  });
});
