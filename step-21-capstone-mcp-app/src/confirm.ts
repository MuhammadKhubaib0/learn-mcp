// Confirmations for destructive tools (step 16, prompt 4; risk R2 in SECURITY.md).
//
// Plan (why it looks like this):
// 1. A destructive tool first asks the PERSON, not the model:
//    - a client that declared elicitation gets input_required with a form-mode
//      elicitation (the 2026-07-28 multi-round-trip pattern). The retry brings
//      the answer in ctx.mcpReq.inputResponses and our requestState back;
//    - any other client gets the two-call fallback: the first call changes
//      nothing and returns a sealed confirmation_token, and only a second call
//      that sends it back (plus confirm_text for typed confirmations) acts.
// 2. Two strengths (SECURITY.md explains the choice):
//    - typed, for what can't be undone (remove_member, clear_draft): the person
//      types the member's email, or CLEAR;
//    - yes/no, for admin edits that can be redone (settings, the playbook,
//      replacing a policy document, a bulk import).
// 3. requestState and the fallback token are sealed by the MCP SDK's
//    createRequestStateCodec (HMAC-SHA256, constant-time checks), keyed by the
//    Worker secret REQUEST_STATE_SECRET, valid for TTL_SECONDS. The codec's
//    bind() can only see the request's context, not the tool's arguments, so:
//      - bind = the verified company, user and client (an HMAC tag, never in
//        clear): another user or company gets "-32602 Invalid or expired
//        requestState" from the SDK before any handler runs;
//      - the signed payload = the tool, a SHA-256 of its arguments, a summary,
//        what must be typed, and a random nonce. The handler checks the tool and
//        the arguments are the same as the ones confirmed.
//    The payload is signed, NOT encrypted: anyone holding it can read it, so it
//    holds nothing secret.
// 4. Single use: the nonce is spent in the caller's UserState object (one atomic
//    check-and-record) right before the action runs, so the same state or token
//    can't confirm a second action, even within the 5 minutes. A spent nonce is
//    never un-spent, even if the action then fails: the person confirms again.
// 5. Forms ask only for confirm (yes/no) or confirm_text (a short typed word).
//    Never passwords, tokens or payment details (a test scans every form).

import { env } from "cloudflare:workers";
import { type InputRequiredResult, type ServerContext, acceptedContent, createRequestStateCodec, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";
import { PAID_PLANS } from "./billing-rules";
import { withErrorType } from "./observe";
import { type TenantContext, tenantOf } from "./tenant";
import { userState } from "./user-state";

export const TTL_SECONDS = 300;
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
/** The tool input fields the two-call fallback uses. Never part of the arguments' hash. */
export const CONFIRM_FIELDS = ["confirmation_token", "confirm_text"] as const;

/** The secret, checked when the Worker starts: missing or short means no deploy. */
function requireStateSecret(secret: string | undefined): string {
  if (!secret || secret.length < 32 || secret.startsWith("replace-me")) {
    throw new Error("REQUEST_STATE_SECRET is missing, too short or still the example value. Set a random value of at least 32 characters (.dev.vars locally, a Worker secret when deployed).");
  }
  return secret;
}
const STATE_KEY = requireStateSecret((env as { REQUEST_STATE_SECRET?: string }).REQUEST_STATE_SECRET);

// ---- Upgrade links (step 20) ---------------------------------------------------
// Sealed here because only this file reads REQUEST_STATE_SECRET. They get a key of
// their own, derived from it, so a link can never pass as a confirmation or the
// other way round. Signed, not encrypted: the IDs inside are not secret.
const UPGRADE_LINK_MINUTES = 30;
const UpgradeSchema = z.object({ orgId: z.string().min(1), userId: z.string().min(1), plan: z.enum(PAID_PLANS) });
export type UpgradeRequest = z.infer<typeof UpgradeSchema>;
const upgradeKey = async () => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`upgrade-link:${STATE_KEY}`)));

/** Seals who may buy which plan for which company, for 30 minutes. */
export async function sealUpgradeLink(request: UpgradeRequest): Promise<string> {
  return new SignJWT({ ...request }).setProtectedHeader({ alg: "HS256" }).setExpirationTime(`${UPGRADE_LINK_MINUTES}m`).sign(await upgradeKey());
}

/** What a link was sealed for, or null if it was changed, made up or has expired. */
export async function openUpgradeLink(link: string): Promise<UpgradeRequest | null> {
  try {
    const { payload } = await jwtVerify(link, await upgradeKey(), { algorithms: ["HS256"], requiredClaims: ["exp"] });
    return UpgradeSchema.parse(payload);
  } catch {
    return null;
  }
}

/** What the seal carries. Signed, readable by whoever holds it: nothing secret. */
export type ConfirmPayload = {
  v: 1;
  tool: string;
  argsHash: string;
  summary: string;
  /** typed confirmations: what the person must type; absent = yes/no. */
  expect?: string;
  nonce: string;
};

/**
 * The binding: the verified company, user and client of THIS request. Step 17
 * (ARCHITECTURE.md rule 4): it asks tenantOf, like every other handler, and so
 * fails closed: a request with no tenant throws, so no confirmation is ever
 * sealed for, or accepted from, an empty company and user.
 */
export function bindOf(ctx: ServerContext): string {
  const tenant = tenantOf(ctx);
  return JSON.stringify(["confirm", tenant.orgId, tenant.userId, tenant.clientId]);
}

let built: ReturnType<typeof createRequestStateCodec<ConfirmPayload>> | undefined;
/** The codec, built on first use (nothing is built at start-up but the secret check). */
export function codec() {
  built ??= createRequestStateCodec<ConfirmPayload>({ key: STATE_KEY, ttlSeconds: TTL_SECONDS, bind: bindOf });
  return built;
}

/** For McpServer's options: the SDK refuses a bad requestState before any handler runs. */
export const verifyRequestState = (state: string, ctx: ServerContext) => codec().verify(state, ctx);

/** Canonical JSON: object keys sorted, so the same arguments always hash the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** SHA-256 of the tool's arguments, without the fallback's own fields. */
export async function argsHash(args: Record<string, unknown>): Promise<string> {
  const rest = Object.fromEntries(Object.entries(args).filter(([k]) => !(CONFIRM_FIELDS as readonly string[]).includes(k)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(rest)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Which kinds of question this client can show. A bare `elicitation: {}` means forms only. */
function clientDeclares(ctx: ServerContext, mode: "form" | "url"): boolean {
  const caps = ctx.mcpReq.envelope?.[CLIENT_CAPABILITIES as keyof typeof ctx.mcpReq.envelope] as { elicitation?: { form?: unknown; url?: unknown } } | undefined;
  const elicitation = caps?.elicitation;
  if (typeof elicitation !== "object" || elicitation === null) return false;
  return mode === "url" ? !!elicitation.url : !!elicitation.form || !elicitation.url;
}

/**
 * Who must agree, in the same words everywhere a model reads it (0.12.1).
 * "The person" alone was read by ChatGPT as the person being invited.
 */
export const WHO_AGREES =
  "The one who must agree is the user of this chat: the person who is signed in and making this request. It is not the person named in the request, and no one else needs to agree.";

/** The same, said to the person looking at a form or a link (step 20). */
export const YOU_AGREE = "You, the user of this chat, are the one who agrees; no one else needs to.";

/** The two forms. Only these fields, ever. */
export const YES_NO_SCHEMA = z.object({ confirm: z.boolean().describe("Yes to go ahead, no to stop.") });
export const TYPED_SCHEMA = z.object({ confirm_text: z.string().max(254).describe("Type exactly what the message asks for.") });

export type ConfirmSpec = {
  tool: string;
  args: Record<string, unknown>;
  /** One sentence the person reads: exactly what will happen. */
  summary: string;
  /** For typed confirmations: what the person must type (an email, or CLEAR). */
  typed?: string;
};

type ToolText = { isError: true; content: Array<{ type: "text"; text: string }> };
const refuse = (text: string): ToolText => ({ isError: true, content: [{ type: "text", text }] });

/** The outcome: go ahead, or the answer to send back instead of acting. */
export type ConfirmOutcome = { ok: true } | { ok: false; result: ToolText | InputRequiredResult };

const matches = (typed: string, expected: string) =>
  expected.includes("@") ? typed.trim().toLowerCase() === expected.toLowerCase() : typed.trim() === expected;

/**
 * Asks for, or checks, a confirmation. Call it at the start of a destructive
 * tool, after the tool's own checks (role, input). Only `{ ok: true }` means act.
 */
export async function confirm(ctx: ServerContext, tenant: TenantContext, spec: ConfirmSpec): Promise<ConfirmOutcome> {
  const hash = await argsHash(spec.args);
  const fresh = async (): Promise<ConfirmPayload> => ({
    v: 1, tool: spec.tool, argsHash: hash, summary: spec.summary, ...(spec.typed ? { expect: spec.typed } : {}), nonce: crypto.randomUUID(),
  });
  const ask = spec.typed
    ? `${spec.summary} This can't be undone. To confirm, type ${spec.typed === "CLEAR" ? "CLEAR" : `the email ${spec.typed}`}.`
    : `${spec.summary} Go ahead?`;

  // The payload must be for THIS tool and THESE arguments, and not used before.
  const accept = async (payload: ConfirmPayload | undefined, answer: { typed?: string; yes?: boolean } | undefined): Promise<ConfirmOutcome> => {
    if (!payload || payload.v !== 1) return { ok: false, result: refuse("The confirmation is missing, so nothing was changed. Ask again to get a new one.") };
    if (payload.tool !== spec.tool || payload.argsHash !== hash) {
      return { ok: false, result: refuse("That confirmation was for a different action or different details, so nothing was changed. Ask again to confirm this one.") };
    }
    if (payload.expect !== undefined) {
      if (typeof answer?.typed !== "string" || !matches(answer.typed, payload.expect)) {
        return { ok: false, result: refuse("The typed confirmation didn't match, so nothing was changed.") };
      }
    } else if (answer?.yes !== true) {
      return { ok: false, result: refuse("Not confirmed, so nothing was changed.") };
    }
    const spent = await userState(tenant).spendConfirmation(payload.nonce, Date.now() + TTL_SECONDS * 1000);
    if (!spent) return { ok: false, result: refuse("That confirmation was already used, so nothing was changed. Each confirmation works once; ask again.") };
    return { ok: true };
  };

  if (clientDeclares(ctx, "form")) {
    const payload = ctx.mcpReq.requestState<ConfirmPayload>();
    const responses = ctx.mcpReq.inputResponses;
    const hasAnswer = !!responses && Object.hasOwn(responses, "confirm");
    if (!payload && !hasAnswer) {
      // First round: ask the person, and seal what they're being asked about.
      const form = spec.typed ? TYPED_SCHEMA : YES_NO_SCHEMA;
      return {
        ok: false,
        result: inputRequired({
          inputRequests: { confirm: inputRequired.elicit({ message: `${ask} ${YOU_AGREE}`, requestedSchema: form }) },
          requestState: await codec().mint(await fresh(), ctx),
        }),
      };
    }
    if (!hasAnswer) return { ok: false, result: refuse("No answer to the confirmation came back, so nothing was changed.") };
    const typed = spec.typed ? acceptedContent(responses, "confirm", TYPED_SCHEMA) : undefined;
    const yes = spec.typed ? undefined : acceptedContent(responses, "confirm", YES_NO_SCHEMA);
    if (spec.typed ? !typed : !yes) return { ok: false, result: refuse("The confirmation was declined or cancelled, so nothing was changed.") };
    return accept(payload, { typed: typed?.confirm_text, yes: yes?.confirm });
  }

  // The two-call fallback.
  const token = spec.args.confirmation_token;
  if (typeof token !== "string" || token === "") {
    const minted = await codec().mint(await fresh(), ctx);
    const how = spec.typed
      ? `${WHO_AGREES} Ask this user first. If they agree, call ${spec.tool} again with the same arguments plus confirmation_token (below) and confirm_text set to what they type (${spec.typed === "CLEAR" ? "CLEAR" : `the email ${spec.typed}`}).`
      : `${WHO_AGREES} Ask this user first. If they agree, call ${spec.tool} again with the same arguments plus confirmation_token (below).`;
    return {
      ok: false,
      result: withErrorType(refuse(`Nothing was changed yet: this needs confirmation from the user of this chat. ${ask}\n${how} It works once, for ${TTL_SECONDS / 60} minutes.\nconfirmation_token: ${minted}`), "confirmation_needed"),
    };
  }
  let payload: ConfirmPayload;
  try {
    payload = await codec().verify(token, ctx);
  } catch {
    return { ok: false, result: refuse("That confirmation_token isn't valid for you, or has expired, so nothing was changed. Ask again to get a new one.") };
  }
  return accept(payload, { typed: typeof spec.args.confirm_text === "string" ? spec.args.confirm_text : undefined, yes: true });
}

/** Step 20: what came of asking the user to open a page outside the chat. */
export type OpenOutcome =
  | { kind: "ask"; result: InputRequiredResult }
  | { kind: "answered"; accepted: boolean }
  | { kind: "refused"; result: ToolText }
  | { kind: "unsupported" }; // this client can't show a link request: give the plain link

/**
 * Asks the user to open a page with a URL-mode elicitation, so nothing they type
 * there (card details) passes through the chat. "accepted" means only that they
 * agreed to open it, never that they paid. The state is sealed like a
 * confirmation's; it isn't spent, because answering changes nothing.
 */
export async function askToOpen(ctx: ServerContext, spec: { tool: string; args: Record<string, unknown>; message: string; url: () => Promise<string> }): Promise<OpenOutcome> {
  if (!clientDeclares(ctx, "url")) return { kind: "unsupported" };
  const hash = await argsHash(spec.args);
  const payload = ctx.mcpReq.requestState<ConfirmPayload>();
  const responses = ctx.mcpReq.inputResponses;
  const hasAnswer = !!responses && Object.hasOwn(responses, "open");
  if (!payload && !hasAnswer) {
    const state: ConfirmPayload = { v: 1, tool: spec.tool, argsHash: hash, summary: spec.message, nonce: crypto.randomUUID() };
    return {
      kind: "ask",
      result: inputRequired({
        inputRequests: { open: inputRequired.elicitUrl({ message: `${spec.message} ${YOU_AGREE}`, url: await spec.url() }) },
        requestState: await codec().mint(state, ctx),
      }),
    };
  }
  if (!payload || payload.tool !== spec.tool || payload.argsHash !== hash) {
    return { kind: "refused", result: refuse("That answer was for a different request, so nothing was changed. Ask again.") };
  }
  const answer = inputResponse(responses, "open");
  return { kind: "answered", accepted: answer.kind === "elicit" && answer.action === "accept" };
}

/** The two fallback fields, added to each confirmed tool's input schema. */
export const confirmFields = {
  confirmation_token: z.string().max(2000).optional()
    .describe(`Only for clients that can't show a confirmation form: the token from this tool's first answer, sent back after the user has agreed. ${WHO_AGREES}`),
  confirm_text: z.string().max(254).optional()
    .describe(`Only with confirmation_token, for actions that can't be undone: exactly what the user typed to confirm. ${WHO_AGREES}`),
};
