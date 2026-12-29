// Risk R18: staging and production must share nothing, so a mistake or a test on
// staging can't touch a customer's data. Checked in the text of the config,
// because importing it would run its own --mode guard.
import { describe, expect, it } from "vitest";

// @ts-expect-error import.meta.glob is provided by Vite at build time
const files = import.meta.glob(["../cloudflare.config.ts", "../package.json", "../vitest.config.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const config = files["../cloudflare.config.ts"] ?? "";

/** Every quoted value of one environment: the Worker, address, database, Hyperdrive and limits. */
function valuesOf(stage: string): string[] {
  const block = config.match(new RegExp(`\\n\\t${stage}: \\{\\n([\\s\\S]*?)\\n\\t\\},`))?.[1] ?? "";
  return [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

describe("staging and production are separate", () => {
  it("1. no two environments share a Worker, address, database, Hyperdrive or rate limit", () => {
    const all = ["production", "staging", "development"].map(valuesOf);
    for (const values of all) expect(values).toHaveLength(8);
    expect(new Set(all.flat()).size).toBe(24);
  });

  it("2. below the table, the config names no environment's value itself", () => {
    const rest = config.slice(config.indexOf("export default"));
    for (const value of ["production", "staging", "development"].flatMap(valuesOf)) expect(rest).not.toContain(`"${value}"`);
  });

  it("3. every command that builds, deploys or changes a remote resource says its environment", () => {
    const scripts = (JSON.parse(files["../package.json"] ?? "{}") as { scripts: Record<string, string> }).scripts;
    const cf = Object.entries(scripts).filter(([, command]) => /(^|&& )cf /.test(command));
    expect(cf.length).toBeGreaterThan(5);
    for (const [name, command] of cf) {
      const mode = command.match(/--mode (\w+)/)?.[1];
      expect(mode, name).toBeDefined();
      const named = name.match(/:(staging|production)$/)?.[1];
      if (named) expect(mode, name).toBe(named);
    }
  });

  it("4. the tests accept only the dev or staging database, or none", () => {
    expect(files["../vitest.config.ts"]).toContain('if (![".dev.vars", ".dev.vars.staging", "none"].includes(VARS_FILE))');
  });
});
