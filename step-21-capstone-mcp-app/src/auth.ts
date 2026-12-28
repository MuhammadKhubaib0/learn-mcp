// The Worker's Better Auth instance: the "front desk" that signs people in and
// hands MCP clients their access tokens.
//
// Plan (why it is built this way):
// 1. Build it ONCE at module level, like the MCP handler. `env` from
//    "cloudflare:workers" gives us the D1 binding, the secret and the URL
//    without waiting for a request. The instance holds configuration only,
//    never request data, so sharing it across requests is safe.
// 2. D1 (env.DB) is Better Auth's database: users, sessions, signing keys,
//    registered apps, companies and members. Auth data only.
// 3. Every session must say which company it is working in, because the OAuth
//    flow copies that company into the access token (auth-options.ts). So when
//    a session is created, one hook:
//    - finds a company the user belongs to and makes it the session's company;
//    - if there is none (the user's FIRST sign-in), creates their personal
//      company, "<name>'s company", with them as admin, and uses that.
//    Why the session hook and not a "user created" hook: on sign-up Better Auth
//    creates the first session BEFORE "user created" hooks run, so that session
//    would have no company (a test caught this).
//    A person who belongs to several companies (they accepted an invitation)
//    picks one on /select-company while connecting; the two checks for that
//    picker are below (companyChecks), passed into auth-options.ts.
// 4. The hook names its return type: it uses `auth` inside `auth`'s own
//    definition, and TypeScript needs the type written out to break that loop.
// 5. The secret and the public URL come from env, never from code: the secret
//    from .dev.vars locally and a Worker secret when deployed.
// 6. Fail closed on a bad secret. Better Auth falls back to a built-in default
//    secret (public in its source code) and refuses it only when it thinks it
//    runs in "production", which it can't tell on Workers. A Worker deployed
//    without BETTER_AUTH_SECRET could then sign sessions with a key anyone can
//    look up. So we check it ourselves, and the Worker refuses to start
//    (a deploy is rejected) rather than run with a weak or missing secret.

import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { type CompanyChecks, schemaOptions } from "./auth-options";
import { MAX_NAME, requireGoodName } from "./names";

// The public origin of this Worker, e.g. https://learn-mcp-step-21.<subdomain>.workers.dev
// (cloudflare.config.ts), or http://localhost:8787 locally (.dev.vars).
const baseURL = env.BETTER_AUTH_URL;

// At least 32 characters, and not the placeholder from .dev.vars.example.
export function requireStrongSecret(secret: string | undefined): string {
  if (!secret || secret.length < 32 || secret.startsWith("replace-me")) {
    throw new Error(
      "BETTER_AUTH_SECRET is missing, too short or still the example value. Set a random value of at least 32 characters: .dev.vars locally, a Worker secret when deployed.",
    );
  }
  return secret;
}

// The MCP endpoint is the protected resource: tokens are minted for this URL.
export const MCP_RESOURCE = `${baseURL}/mcp`;

// The company a session works in: the user's first membership, or a new
// personal company when they have none yet.
async function companyForUser(userId: string): Promise<string> {
  const { adapter } = await auth.$context;
  const membership = await adapter.findOne<{ organizationId: string }>({
    model: "member",
    where: [{ field: "userId", value: userId }],
  });
  if (membership) return membership.organizationId;

  const user = await adapter.findOne<{ name: string }>({
    model: "user",
    where: [{ field: "id", value: userId }],
  });
  // Called by the server with userId and no request, so Better Auth treats it
  // as a system action, and creatorRole ("admin") makes the user its admin.
  const company = await auth.api.createOrganization({
    body: {
      // At most MAX_NAME characters in all: the name is cut to fit.
      name: `${(user?.name || "My").slice(0, MAX_NAME - 10)}'s company`,
      // Slugs must be unique; the user ID already is.
      slug: `personal-${userId.toLowerCase()}`,
      userId,
    },
  });
  if (!company) throw new Error("Could not create a personal company.");
  return company.id;
}

// For the company picker (auth-options.ts, postLogin): read straight from the
// member table, for the signed-in user only.
const companyChecks: CompanyChecks = {
  async needsPicker(userId, activeOrgId) {
    const { adapter } = await auth.$context;
    const memberships = await adapter.findMany<{ organizationId: string }>({
      model: "member",
      where: [{ field: "userId", value: userId }],
      limit: 100,
    });
    if (memberships.length > 1) return true;
    // One company, but the session points elsewhere (they were removed from
    // that company since): pick again, rather than fail at consent.
    return memberships.length === 1 && memberships[0]!.organizationId !== activeOrgId;
  },
  async isMember(userId, orgId) {
    const { adapter } = await auth.$context;
    const row = await adapter.findOne({
      model: "member",
      where: [{ field: "userId", value: userId }, { field: "organizationId", value: orgId }],
    });
    return row !== null;
  },
};

export const auth = betterAuth({
  ...schemaOptions(MCP_RESOURCE, companyChecks),
  // D1 binding passed straight in: Better Auth talks to it with its built-in
  // SQLite query builder, the same dialect the migration was generated for.
  database: env.DB,
  // Signs session cookies and the OAuth flow's signed query, and protects the
  // JWT signing keys stored in D1. At least 32 random characters, never in git.
  secret: requireStrongSecret(env.BETTER_AUTH_SECRET),
  // Where Better Auth lives: its endpoints are under {baseURL}/api/auth, which
  // is also the token issuer ("iss").
  baseURL,
  // Turn off the jwt() plugin's /api/auth/token endpoint, which hands a signed
  // JWT to any signed-in browser session. MCP clients get their tokens from
  // /oauth2/token instead, so this one is only extra attack surface.
  // And the organization plugin's own ways to invite, join, remove or change
  // people. They need no secret, no confirmation and leave no audit row, so they
  // would be a way around src/company-admin.ts. get-full-organization would show
  // every member the open invitations.
  disabledPaths: [
    "/token",
    "/organization/invite-member",
    "/organization/accept-invitation",
    "/organization/reject-invitation",
    "/organization/cancel-invitation",
    "/organization/get-invitation",
    "/organization/list-invitations",
    "/organization/list-user-invitations",
    "/organization/remove-member",
    "/organization/update-member-role",
    "/organization/get-full-organization",
  ],
  databaseHooks: {
    // src/names.ts: a display name is short, one line and plain,
    // at sign-up and whenever it changes.
    user: {
      create: { before: async (user) => { requireGoodName(user.name, "Name"); } },
      update: { before: async (user) => { if (user.name !== undefined) requireGoodName(user.name, "Name"); } },
    },
    session: {
      create: {
        before: async (session): Promise<{ data: typeof session & { activeOrganizationId: string } }> => ({
          data: { ...session, activeOrganizationId: await companyForUser(session.userId) },
        }),
      },
    },
  },
});
