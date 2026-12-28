// Better Auth's setup that needs NO Worker bindings: the plugins (which decide
// the database schema) and how the MCP OAuth server behaves.
//
// Plan (why this file exists on its own):
// 1. Every Better Auth plugin adds tables or columns: jwt() a signing-keys
//    table, organization() companies and members, mcp() registered apps and
//    tokens. So the plugin list IS the schema.
// 2. Two places need that list: the Worker (src/auth.ts) and the Better Auth
//    CLI, which reads auth.schema.ts to write our SQL migration. Keeping it here,
//    once, means the migration can never drift from what the Worker runs.
// 3. This file must not import "cloudflare:workers" or read secrets, because the
//    CLI runs it in Node.js on your machine, not in the Workers runtime.
// 4. The database, the secret, the real URL and the hooks that create a
//    personal company are added in src/auth.ts, where the Worker's env exists.

import { mcp } from "@better-auth/mcp";
import { jwt, organization } from "better-auth/plugins";
import { requireGoodName } from "./names";

// Where the sign-in and consent pages live on this Worker (src/pages.ts). mcp()
// sends the browser there during the OAuth flow.
export const LOGIN_PAGE = "/sign-in";
export const CONSENT_PAGE = "/consent";
// Where a person in more than one company picks which one to connect with.
export const SELECT_COMPANY_PAGE = "/select-company";

// The access-token claim that carries the company the user connected with.
// Custom claims get a URL-shaped name so they never clash with standard ones.
export const ORG_CLAIM = "https://stockroom.example/org_id";

// The AI apps allowed to connect, by their exact OAuth callback URL.
// Why: anyone can register a client (unauthenticated DCR), with any name and any
// https redirect URI. Without this list, an attacker could register "Claude"
// with a callback on their own site, send a Stockroom user the authorize link,
// and receive a code after the user clicks Allow. With it, a code is only ever
// sent to these callbacks. To support another MCP client, add its exact callback.
export const TRUSTED_REDIRECT_URIS: readonly string[] = [
  "https://claude.ai/api/mcp/auth_callback", // claude.ai and Claude Desktop
  "https://chatgpt.com/connector_platform_oauth_redirect", // ChatGPT
];

// Loopback callbacks (http://localhost:<port>/..., 127.0.0.1, [::1]) are only
// reachable on the user's own machine, so local tools such as the MCP Inspector
// may use them.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isTrustedRedirectUri(uri: string): boolean {
  if (TRUSTED_REDIRECT_URIS.includes(uri)) return true;
  try {
    const url = new URL(uri);
    return (url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTS.has(url.hostname) && url.hash === "";
  } catch {
    return false;
  }
}

// mcpResource: the public URL of /mcp, e.g.
// https://learn-mcp-step-21.<subdomain>.workers.dev/mcp. Tokens are minted FOR
// this URL (their audience), so a token meant for another server fails here.
// The company picker needs the database (who belongs where), which this file
// may not touch (see the plan above), so src/auth.ts passes these two checks
// in. Without them (the Better Auth CLI), there is no picker.
export interface CompanyChecks {
  // True when the person should pick a company: they belong to more than one,
  // or the session's company is no longer one of theirs.
  needsPicker: (userId: string, activeOrgId: string | null | undefined) => Promise<boolean>;
  isMember: (userId: string, orgId: string) => Promise<boolean>;
}

export function schemaOptions(mcpResource: string, companies?: CompanyChecks) {
  return {
    // Sign-in with email and password: no third-party account or email service
    // needed, the simplest thing that works. No customer asked for SSO (NOTES.md).
    emailAndPassword: { enabled: true },
    plugins: [
      // Signs access tokens as JWTs, so /mcp can check them with a public key
      // instead of a database lookup for the token itself.
      jwt(),
      // Companies (tenants), members and roles. Whoever creates a company is its
      // "admin" (Better Auth's default would be "owner"), so we only ever use
      // two roles: admin (a manager) and member (staff).
      // Invitations are ours (src/company-admin.ts), so src/auth.ts turns the
      // plugin's own endpoints for them off. secretHash is the one column we add:
      // the SHA-256 of an invitation link's secret (migrations/0002).
      organization({
        creatorRole: "admin",
        schema: { invitation: { additionalFields: { secretHash: { type: "string", required: false, unique: true, input: false, returned: false } } } },
        // src/names.ts: a company name is short, one line and plain.
        organizationHooks: {
          beforeCreateOrganization: async ({ organization }) => { requireGoodName(organization.name, "Company name"); },
          beforeUpdateOrganization: async ({ organization }) => {
            if (organization.name !== undefined) requireGoodName(organization.name, "Company name");
          },
        },
      }),
      // Better Auth as the OAuth 2.1 server for MCP clients (Claude, ChatGPT).
      // It also serves the discovery documents clients read after a 401.
      mcp({
        resource: mcpResource,
        loginPage: LOGIN_PAGE,
        consentPage: CONSENT_PAGE,
        // Only the flow a person signs in through, plus refresh. No
        // client_credentials: a self-registered app must never get a token
        // without a person behind it.
        grantTypes: ["authorization_code", "refresh_token"],
        // The identity scopes plus this server's three (src/scopes.ts).
        // Advertised in the authorization-server metadata, so clients can ask for
        // them; the MCP plugin copies the non-identity ones into the
        // protected-resource metadata's scopes_supported.
        scopes: ["openid", "profile", "email", "offline_access", "stockroom:read", "stockroom:write", "stockroom:admin"],
        // Dynamic Client Registration: the fallback the 2026-07-28 spec still
        // allows. CIMD needs a safe fetch transport that Better Auth doesn't ship
        // for Workers yet (see step 4's NOTES.md), so DCR is how clients register here.
        // "Unauthenticated" means an app can register without a pre-shared key,
        // which is how Claude and ChatGPT register; a registration alone grants
        // nothing until a person signs in and allows it.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Strict refresh-token rotation: a used refresh token never works again.
        refreshTokenReuseInterval: 0,
        // At authorize time, the redirect URI must BOTH match one the client
        // registered (Better Auth's default check, defaultResult) AND be on our
        // allowlist above. A client registered with any other callback can
        // never receive a code.
        validateRedirectUri: (uri, _registered, defaultResult) => defaultResult && isTrustedRedirectUri(uri),
        // Ties each consent and token to the company the user is in when they
        // connect (the session's active company, set in src/auth.ts). It runs
        // after sign-in and before the consent page.
        postLogin: {
          // A person in two or more companies picks one here, after sign-in
          // and before consent (book lesson 18.10). The page sets the session's
          // active company (Better Auth checks membership), then calls
          // /oauth2/continue, which runs shouldRedirect again with
          // isContinuation true. We return false then, ALWAYS, so the flow
          // moves on and can never loop back to the picker; a continuation
          // proves nothing by itself, so consentReferenceId below re-checks
          // the chosen company before any token is minted.
          page: SELECT_COMPANY_PAGE,
          shouldRedirect: async ({ user, session, isContinuation }) =>
            !isContinuation && !!companies && (await companies.needsPicker(user.id, session.activeOrganizationId as string | null | undefined)),
          consentReferenceId: async ({ user, session }) => {
            const orgId = session.activeOrganizationId;
            // Never mint a token that doesn't say which company it is for...
            if (typeof orgId !== "string" || orgId === "") {
              throw new Error("No active company on this session.");
            }
            // ...or for a company the person no longer belongs to.
            if (companies && !(await companies.isMember(user.id, orgId))) {
              throw new Error("You're not a member of the company this session points at. Reconnect and pick one of your companies.");
            }
            return orgId;
          },
        },
        // Copy that company into every access token. The token is signed, so
        // /mcp can trust it; a tool argument could be anything.
        customAccessTokenClaims: ({ referenceId }) => {
          if (!referenceId) throw new Error("Token has no company.");
          return { [ORG_CLAIM]: referenceId };
        },
      }),
    ],
  };
}
