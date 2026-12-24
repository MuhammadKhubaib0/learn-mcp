// The rollback helper's rules (step 18, prompt 6). Pure: no Node or Worker
// imports, so scripts/rollback.ts and the offline test (test/rollback.test.ts)
// use exactly the same checks.
//
// Plan (why it looks like this):
// 1. A rollback is a new DEPLOYMENT of a version that already exists:
//    cf workers deployments create --strategy percentage --versions [...].
//    Nothing is built or uploaded, and triggers (queue consumers, the Workflow)
//    belong to the script, so they aren't touched.
// 2. The Worker comes from --mode, never from a typed name, so a staging drill
//    can't hit production by a typo. The names match cloudflare.config.ts.
// 3. Production needs --yes-production as well: a rollback there changes what
//    paying customers run, so it can't happen by leaving out a flag.
// 4. Version IDs must be full UUIDs (a short prefix could match nothing, or
//    the wrong version). A split names two different versions whose
//    percentages add up to 100.

export const WORKERS = { staging: "learn-mcp-step-18-staging", production: "learn-mcp-step-18" } as const;
export type Mode = keyof typeof WORKERS;

export interface RollbackPlan {
  mode: Mode;
  worker: string;
  versions: Array<{ version_id: string; percentage: number }>;
  dryRun: boolean;
  profile: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const USAGE =
  "Usage: node scripts/rollback.ts --mode staging|production --to <version-uuid> [--percent N --with <version-uuid>] [--dry-run] [--yes-production] [--profile name]";

/** Turns the command line into a checked plan. Throws with a clear reason. */
export function parseRollbackArgs(argv: string[]): RollbackPlan {
  const value = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    if (i === -1) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value. ${USAGE}`);
    return v;
  };
  const known = new Set(["--mode", "--to", "--percent", "--with", "--dry-run", "--yes-production", "--profile"]);
  for (const a of argv) if (a.startsWith("--") && !known.has(a)) throw new Error(`Unknown option ${a}. ${USAGE}`);

  const mode = value("--mode");
  if (mode !== "staging" && mode !== "production") throw new Error(`--mode must be staging or production. ${USAGE}`);
  if (mode === "production" && !argv.includes("--yes-production")) {
    throw new Error("A production rollback also needs --yes-production. Follow RELEASE.md: record the current version first.");
  }
  const to = value("--to");
  if (!to || !UUID.test(to)) throw new Error(`--to must be a full version UUID (from deployments list). ${USAGE}`);

  const percentText = value("--percent");
  const withVersion = value("--with");
  let versions: RollbackPlan["versions"];
  if (percentText === undefined && withVersion === undefined) {
    versions = [{ version_id: to, percentage: 100 }];
  } else {
    if (percentText === undefined || withVersion === undefined) throw new Error(`A split needs both --percent and --with. ${USAGE}`);
    const percent = Number(percentText);
    if (!Number.isInteger(percent) || percent < 1 || percent > 99) throw new Error("--percent must be a whole number from 1 to 99 (the share for --to).");
    if (!UUID.test(withVersion)) throw new Error("--with must be a full version UUID.");
    if (withVersion === to) throw new Error("--to and --with must be different versions.");
    versions = [{ version_id: to, percentage: percent }, { version_id: withVersion, percentage: 100 - percent }];
  }
  return { mode, worker: WORKERS[mode], versions, dryRun: argv.includes("--dry-run"), profile: value("--profile") ?? "step16" };
}

/**
 * How rollback.ts starts cf: node.exe directly, never through a shell. cmd and
 * PowerShell can strip the double quotes from the inline versions JSON.
 */
export const SPAWN_OPTIONS = { stdio: "inherit", shell: false } as const;

/**
 * The cf arguments for a plan. The versions are inline JSON, as one argument:
 * cf 1.1.0 lists --versions @file in its help but refuses it ("Invalid JSON").
 */
export function cfArgs(plan: RollbackPlan): string[] {
  return [
    "workers", "deployments", "create",
    "--worker", plan.worker,
    "--strategy", "percentage",
    "--versions", JSON.stringify(plan.versions),
    "--mode", plan.mode,
    "--profile", plan.profile,
    ...(plan.dryRun ? ["--dry-run"] : []),
  ];
}
