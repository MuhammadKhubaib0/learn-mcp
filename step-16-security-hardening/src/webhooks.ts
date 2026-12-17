// Webhook delivery for the Events extension (step 15): checking a client's
// callback URL, signing deliveries, the verification challenge, and one POST
// with hard limits.
//
// Plan (why it looks like this):
// 1. We check every callback URL ourselves, when the subscription is made AND
//    before every delivery, rather than trusting the platform to block internal
//    addresses (README prompt 4):
//    - https only, on the default port, with no user name, password or
//      fragment in the URL;
//    - not an IP literal or a name in a private, loopback, link-local or other
//      special-purpose range, and not localhost or a local-only suffix;
//    - every address the host resolves to (A and AAAA, looked up over
//      DNS-over-HTTPS) must be public.
//    THE GAP, kept honest: a Worker's fetch can't be pinned to the address we
//    checked, so a host that answers a public address to our lookup and a
//    private one a moment later (DNS rebinding) isn't fully stopped by our own
//    check. Cloudflare's own network also refuses private destinations, but we
//    don't rely on that.
// 2. Redirects are never followed (redirect: "manual"); a 3xx is a failure.
// 3. Signing follows Standard Webhooks, as the spec and ChatGPT expect:
//    HMAC-SHA256 over "<webhook-id>.<webhook-timestamp>.<raw body>" with the
//    base64-decoded part of the client's whsec_ secret, sent as "v1,<base64>".
//    During a secret change both keys sign (space-separated signatures).
// 4. Each POST has a timeout and reads at most a few KB of the reply. The
//    receiver's reply is used only to compare the verification challenge; it
//    is never shown to the model, returned by a tool, or logged.
// 5. The secret itself is never logged or returned: only the byte array used
//    to sign is passed around, and only inside this Worker.

/** How long one POST may take. */
export const DELIVERY_TIMEOUT_MS = 5_000;
/** The most of a receiver's reply we read (and then throw away, except a challenge). */
export const MAX_RESPONSE_BYTES = 4_096;
/** The spec's recommended ceiling for one delivery's body. */
export const MAX_BODY_BYTES = 262_144;

const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/** The checks that need no network: shape, scheme, port, credentials and obvious local names. */
export function checkCallbackUrlShape(raw: unknown): UrlCheck {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return { ok: false, reason: "The callback URL must be a string of at most 2048 characters." };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "The callback URL isn't a valid URL." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "The callback URL must use https." };
  if (url.username || url.password) return { ok: false, reason: "The callback URL must not contain a user name or password." };
  if (url.hash) return { ok: false, reason: "The callback URL must not contain a fragment (#...)." };
  if (url.port !== "" && url.port !== "443") return { ok: false, reason: "The callback URL must use the default https port (443)." };
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || LOCAL_SUFFIXES.some((s) => host.endsWith(s))) return { ok: false, reason: "The callback URL must not point at a local host name." };
  const literal = ipLiteral(host);
  if (literal) {
    if (!isPublicAddress(literal)) return { ok: false, reason: "The callback URL must not point at a private, loopback or other non-public address." };
  } else if (!host.includes(".")) {
    return { ok: false, reason: "The callback URL's host must be a full domain name." };
  }
  return { ok: true, url };
}

/** "[::1]" -> "::1", "10.0.0.1" -> "10.0.0.1", a name -> null. */
function ipLiteral(host: string): string | null {
  if (host.startsWith("[") && host.endsWith("]")) return host.slice(1, -1);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return host;
  return null;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
}

// IANA's special-purpose IPv4 ranges (and multicast/reserved), as [network, prefix length].
const V4_BLOCKED: Array<[string, number]> = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];

function inV4Range(ip: number, net: string, bits: number): boolean {
  const base = ipv4ToInt(net)!;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((ip & mask) >>> 0) === ((base & mask) >>> 0);
}

/** Expands an IPv6 address to 8 groups of 16 bits, or null if it isn't one. */
function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) return null; // zone IDs are local by definition
  // An embedded IPv4 tail (::ffff:1.2.3.4) becomes two groups.
  const v4 = s.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) {
    const n = ipv4ToInt(v4[2]!);
    if (n === null) return null;
    s = `${v4[1]}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

/** True only for an address on the public internet. Anything unparseable counts as not public. */
export function isPublicAddress(ip: string): boolean {
  const v4 = ipv4ToInt(ip);
  if (v4 !== null) return !V4_BLOCKED.some(([net, bits]) => inV4Range(v4, net, bits));
  const g = ipv6Groups(ip);
  if (!g) return false;
  if (g.every((x) => x === 0)) return false; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return false; // ::1
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible: judge the IPv4 part.
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    return isPublicAddress(`${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`);
  }
  const first = g[0]!;
  if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return false; // fec0::/10 old site-local
  if ((first & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  if (first === 0x2001 && g[1]! < 0x0200) return false; // 2001::/23 special purpose (Teredo, ORCHID...)
  if (first === 0x2001 && g[1] === 0x0db8) return false; // 2001:db8::/32 documentation
  if (first === 0x2002) return false; // 6to4 (can wrap a private IPv4)
  if (first === 0x0064 && g[1] === 0xff9b) return false; // 64:ff9b::/96 NAT64
  if (first === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return false; // 100::/64 discard
  return (first & 0xe000) === 0x2000; // only 2000::/3 is global unicast
}

type Resolver = (name: string, type: "A" | "AAAA") => Promise<string[]>;

/** DNS-over-HTTPS lookup (Cloudflare's public resolver, JSON API). */
export const dohResolve: Resolver = async (name, type) => {
  const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(3_000),
  });
  if (!res.ok) throw new Error(`DNS lookup failed (${res.status})`);
  const json = (await res.json()) as { Status?: number; Answer?: Array<{ type: number; data: string }> };
  const want = type === "A" ? 1 : 28;
  return (json.Answer ?? []).filter((a) => a.type === want).map((a) => a.data);
};

/** Shape checks, then every address the host resolves to must be public. */
export async function checkCallbackUrl(raw: unknown, resolve: Resolver = dohResolve): Promise<UrlCheck> {
  const shape = checkCallbackUrlShape(raw);
  if (!shape.ok) return shape;
  const host = shape.url.hostname;
  if (ipLiteral(host)) return shape; // already checked as a literal
  let addresses: string[];
  try {
    const [a, aaaa] = await Promise.all([resolve(host, "A"), resolve(host, "AAAA")]);
    addresses = [...a, ...aaaa];
  } catch {
    return { ok: false, reason: "The callback URL's host name couldn't be looked up just now." };
  }
  if (addresses.length === 0) return { ok: false, reason: "The callback URL's host name doesn't resolve to any address." };
  if (!addresses.every(isPublicAddress)) return { ok: false, reason: "The callback URL's host name resolves to a private, loopback or other non-public address." };
  return shape;
}

/** The signing key from a whsec_ secret: base64 that decodes to 24-64 bytes, else null. */
export function parseWhsec(secret: unknown): Uint8Array | null {
  if (typeof secret !== "string") return null;
  const m = secret.match(/^whsec_([A-Za-z0-9+/]+={0,2})$/);
  if (!m) return null;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(m[1]!), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  return bytes.length >= 24 && bytes.length <= 64 ? bytes : null;
}

function toBase64(bytes: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}

/** One Standard Webhooks signature: "v1,<base64 HMAC-SHA256 of id.timestamp.body>". */
export async function signWebhook(key: Uint8Array, id: string, timestamp: number, body: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${toBase64(mac)}`;
}

export type PostResult =
  | { kind: "ok"; status: number; reply: string }
  | { kind: "http"; status: number }
  | { kind: "redirect"; status: number }
  | { kind: "timeout" }
  | { kind: "unreachable" };

/** Reads at most MAX_RESPONSE_BYTES of a reply, then stops. */
async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < MAX_RESPONSE_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  await reader.cancel().catch(() => {});
  const all = new Uint8Array(Math.min(total, MAX_RESPONSE_BYTES));
  let at = 0;
  for (const c of chunks) {
    const part = c.subarray(0, all.length - at);
    all.set(part, at);
    at += part.length;
    if (at >= all.length) break;
  }
  return new TextDecoder().decode(all);
}

/**
 * One signed POST. The reply text is returned for the caller's own use (the
 * challenge) and must never be shown to the model or logged.
 */
export async function postSigned(
  url: string,
  keys: Uint8Array[],
  messageId: string,
  subscriptionId: string,
  body: string,
): Promise<PostResult> {
  const timestamp = Math.floor(Date.now() / 1000);
  const signatures = await Promise.all(keys.map((k) => signWebhook(k, messageId, timestamp, body)));
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "webhook-id": messageId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signatures.join(" "),
        "x-mcp-subscription-id": subscriptionId,
      },
      body,
    });
  } catch (error) {
    return (error as Error)?.name === "TimeoutError" ? { kind: "timeout" } : { kind: "unreachable" };
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    return { kind: "redirect", status: res.status };
  }
  if (res.status < 200 || res.status >= 300) {
    await res.body?.cancel().catch(() => {});
    return { kind: "http", status: res.status };
  }
  let reply = "";
  try {
    reply = await readCapped(res);
  } catch {
    reply = "";
  }
  return { kind: "ok", status: res.status, reply };
}

/** Compares two strings in time that doesn't depend on where they differ. */
export function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** The spec's lastError categories, also used as CallbackEndpointError's data.reason. */
export type CallbackReason = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

export function reasonOf(result: Exclude<PostResult, { kind: "ok" }>): CallbackReason {
  switch (result.kind) {
    case "timeout": return "timeout";
    case "unreachable": return "connection_refused";
    case "redirect": return "http_4xx"; // a redirect we won't follow: the endpoint isn't usable as given
    case "http": return result.status >= 500 ? "http_5xx" : "http_4xx";
  }
}

/**
 * The verification handshake: a signed {"type":"verification","challenge":...}
 * that the endpoint must echo as {"challenge": ...} in a 2xx reply.
 */
export async function verifyCallback(url: string, key: Uint8Array, subscriptionId: string): Promise<{ ok: true } | { ok: false; reason: CallbackReason }> {
  const challenge = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
  const result = await postSigned(url, [key], `msg_verify_${crypto.randomUUID()}`, subscriptionId, JSON.stringify({ type: "verification", challenge }));
  if (result.kind !== "ok") return { ok: false, reason: reasonOf(result) };
  let echoed: unknown;
  try {
    echoed = (JSON.parse(result.reply) as { challenge?: unknown }).challenge;
  } catch {
    echoed = undefined;
  }
  return typeof echoed === "string" && sameText(echoed, challenge) ? { ok: true } : { ok: false, reason: "challenge_failed" };
}
