// Step 15, prompt 4: webhook checks and signing (offline, no network: DNS is a stub).
import { describe, expect, it } from "vitest";
import { checkCallbackUrl, checkCallbackUrlShape, isPublicAddress, parseWhsec, sameText, signWebhook } from "../src/webhooks";

describe("callback URL checks (offline)", () => {
  it("1. refuses http, other ports, credentials, fragments and local names", () => {
    for (const bad of [
      "http://example.com/hook", "https://example.com:8443/hook", "https://user:pw@example.com/hook",
      "https://example.com/hook#x", "https://localhost/hook", "https://printer.local/hook", "https://db.internal/hook",
      "https://intranet/hook", "ftp://example.com/x", "not a url", "",
    ]) expect(checkCallbackUrlShape(bad).ok, bad).toBe(false);
    expect(checkCallbackUrlShape("https://hooks.example.com/mcp-events/cb_1").ok).toBe(true);
    expect(checkCallbackUrlShape("https://hooks.example.com:443/x").ok).toBe(true);
  });

  it("2. refuses private, loopback, link-local and other special IP literals, v4 and v6", () => {
    for (const bad of [
      "https://127.0.0.1/", "https://10.1.2.3/", "https://172.16.0.1/", "https://172.31.255.255/", "https://192.168.1.1/",
      "https://169.254.169.254/latest/meta-data", "https://100.64.0.1/", "https://0.0.0.0/", "https://224.0.0.1/",
      "https://[::1]/", "https://[fc00::1]/", "https://[fe80::1]/", "https://[::ffff:127.0.0.1]/", "https://[::ffff:10.0.0.1]/",
      "https://[2001:db8::1]/", "https://[64:ff9b::a00:1]/", "https://[2002:a00:1::]/",
    ]) expect(checkCallbackUrlShape(bad).ok, bad).toBe(false);
    for (const good of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) expect(isPublicAddress(good), good).toBe(true);
  });

  it("3. a name is allowed only if EVERY address it resolves to is public", async () => {
    const dns = (map: Record<string, { A?: string[]; AAAA?: string[] }>) => async (n: string, t: "A" | "AAAA") => map[n]?.[t] ?? [];
    const ok = await checkCallbackUrl("https://good.example.com/h", dns({ "good.example.com": { A: ["93.184.216.34"] } }));
    expect(ok.ok).toBe(true);
    const mixed = await checkCallbackUrl("https://rebind.example.com/h", dns({ "rebind.example.com": { A: ["93.184.216.34", "10.0.0.5"] } }));
    expect(mixed).toMatchObject({ ok: false, reason: expect.stringMatching(/non-public/) });
    const v6 = await checkCallbackUrl("https://v6.example.com/h", dns({ "v6.example.com": { AAAA: ["::1"] } }));
    expect(v6.ok).toBe(false);
    const none = await checkCallbackUrl("https://nowhere.example.com/h", dns({}));
    expect(none).toMatchObject({ ok: false, reason: expect.stringMatching(/doesn't resolve/) });
    const failing = await checkCallbackUrl("https://x.example.com/h", async () => { throw new Error("down"); });
    expect(failing.ok).toBe(false);
  });
});

describe("secrets and signatures (offline)", () => {
  it("4. a whsec_ secret must be base64 of 24 to 64 bytes", () => {
    const b64 = (n: number) => btoa(String.fromCharCode(...new Uint8Array(n).fill(7)));
    expect(parseWhsec(`whsec_${b64(24)}`)?.length).toBe(24);
    expect(parseWhsec(`whsec_${b64(64)}`)?.length).toBe(64);
    for (const bad of [`whsec_${b64(23)}`, `whsec_${b64(65)}`, b64(32), "whsec_", "whsec_!!!", 42, null]) expect(parseWhsec(bad), String(bad)).toBeNull();
  });

  it("5. signs exactly like the Standard Webhooks reference example", async () => {
    // The example published in the Standard Webhooks specification.
    const key = parseWhsec("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw")!;
    const sig = await signWebhook(key, "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}');
    expect(sig).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("6. compares challenges without stopping at the first difference", () => {
    expect(sameText("abc", "abc")).toBe(true);
    expect(sameText("abc", "abd")).toBe(false);
    expect(sameText("abc", "abcd")).toBe(false);
  });
});
