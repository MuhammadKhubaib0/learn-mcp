// Smoke test for a DEPLOYED environment (step 18, prompt 4). Runs on your
// computer or in CI, after a deploy, with Node:
//   npm run smoke:staging
//   npm run smoke:production
//   node scripts/smoke.ts --base https://<worker>.<subdomain>.workers.dev
//
// Plan (why it looks like this):
// 1. It needs no token and no secret, and changes nothing: it only asks what
//    any client asks first. So CI can run it straight after a deploy.
// 2. Three checks, each one a mistake a deploy could make:
//    - POST /mcp with no token gives 401, and WWW-Authenticate points to THIS
//      environment's metadata (a wrong BETTER_AUTH_URL would point elsewhere);
//    - the protected-resource metadata names THIS environment's /mcp as the
//      resource and its own /api/auth as the authorization server, so a token
//      for staging can never be presented to production;
//    - scopes_supported lists the three Stockroom scopes the scope gate needs.
// 3. A short retry: a just-deployed version can take a few seconds to reach
//    every location. Any check still failing after that fails the run (exit 1).

// A module, so top-level await is allowed (the script has no imports).
export {};

const SCOPES = ["stockroom:read", "stockroom:write", "stockroom:admin"];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

const base = arg("--base")?.replace(/\/+$/, "");
if (!base || !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(base)) {
  console.error("Usage: node scripts/smoke.ts --base https://<worker>.<subdomain>.workers.dev");
  process.exit(2);
}
const mcpUrl = `${base}/mcp`;
const metadataUrl = `${base}/.well-known/oauth-protected-resource/mcp`;

type Check = { name: string; ok: boolean; detail: string };

async function runChecks(): Promise<Check[]> {
  const checks: Check[] = [];

  const noToken = await fetch(mcpUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  await noToken.body?.cancel();
  const challenge = noToken.headers.get("www-authenticate") ?? "";
  checks.push({ name: "POST /mcp without a token gives 401", ok: noToken.status === 401, detail: `HTTP ${noToken.status}` });
  checks.push({
    name: "WWW-Authenticate points to this environment's metadata",
    ok: challenge.includes(`resource_metadata="${metadataUrl}"`),
    detail: challenge || "(no header)",
  });

  const response = await fetch(metadataUrl, { headers: { accept: "application/json" } });
  let metadata: { resource?: unknown; authorization_servers?: unknown; scopes_supported?: unknown } = {};
  try {
    metadata = await response.json();
  } catch {
    // Left empty: the checks below then fail with a clear detail.
  }
  checks.push({ name: "metadata answers 200", ok: response.status === 200, detail: `HTTP ${response.status}` });
  checks.push({
    name: "metadata resource is this environment's /mcp",
    ok: metadata.resource === mcpUrl,
    detail: String(metadata.resource),
  });
  const servers = Array.isArray(metadata.authorization_servers) ? metadata.authorization_servers : [];
  checks.push({
    name: "the authorization server is this environment's own",
    ok: servers.length === 1 && servers[0] === `${base}/api/auth`,
    detail: JSON.stringify(servers),
  });
  const scopes = Array.isArray(metadata.scopes_supported) ? metadata.scopes_supported : [];
  checks.push({
    name: "scopes_supported lists the three Stockroom scopes",
    ok: SCOPES.every((s) => scopes.includes(s)),
    detail: JSON.stringify(scopes),
  });
  return checks;
}

let checks: Check[] = [];
for (let attempt = 1; attempt <= 4; attempt++) {
  try {
    checks = await runChecks();
  } catch (error) {
    checks = [{ name: "the server answers", ok: false, detail: error instanceof Error ? error.message : String(error) }];
  }
  if (checks.every((c) => c.ok) || attempt === 4) break;
  await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
}

console.log(`Smoke test of ${base}`);
for (const c of checks) console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
const failed = checks.filter((c) => !c.ok).length;
console.log(failed ? `${failed} check(s) failed.` : "All checks passed.");
process.exit(failed ? 1 : 0);
