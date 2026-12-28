// The two pages a person sees while Claude or ChatGPT connects: sign in, then
// allow the app. Plain HTML with a few lines of script, no React (widgets come
// in step 09).
//
// Plan (how the OAuth flow passes through them):
// 1. The client opens Better Auth's /api/auth/oauth2/authorize. With no session,
//    Better Auth redirects here to /sign-in with a SIGNED copy of the request in
//    the query string (it carries a "sig").
// 2. The sign-in form posts to Better Auth with that query as `oauth_query`.
//    Better Auth checks the signature, signs the person in and answers with the
//    next URL in the flow: the consent page, or straight back to the client.
// 3. /consent shows which app is asking, then posts the person's choice to
//    /api/auth/oauth2/consent, again with `oauth_query`, and follows the URL it
//    gets back (the client's redirect URI, with a code or "access_denied").
// 4. Every value from the URL or the server is put on the page with
//    textContent, never innerHTML, so a crafted link can't inject script.
// 5. The consent page names WHERE the browser goes after Allow (the callback's
//    host, e.g. claude.ai). An app's name is self-chosen at registration and
//    proves nothing; the destination is what a person can actually check.
// 6. No Referer: the URL holds the signed request, and it shouldn't travel to
//    any other site.
// 7. /select-company: a person in two or more companies picks one between
//    sign-in and consent. It sets the session's active company with Better
//    Auth's own endpoint (which checks membership), then continues the signed
//    flow. The token minted at the end speaks for that company only.
// 8. /accept-invitation: the invitee, signed in in this browser, sees which
//    company invited them and accepts. Better Auth's endpoint refuses unless
//    their VERIFIED email matches the invitation. Then they reconnect the app
//    and pick the new company.

const STYLE = `
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a1a; }
  h1 { font-size: 1.4rem; } label { display: block; margin-top: .8rem; }
  input { width: 100%; padding: .5rem; box-sizing: border-box; margin-top: .2rem; }
  button { margin-top: 1rem; padding: .6rem 1rem; cursor: pointer; }
  .muted { color: #555; font-size: .9rem; } .error { color: #b00020; }
  @media (prefers-color-scheme: dark) { body { background: #161616; color: #eee; } .muted { color: #aaa; } }
`;

function page(title: string, body: string, script: string, status = 200): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Stockroom</title><style>${STYLE}</style></head>
<body>${body}<script>${script}</script></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Never cached: the query holds a one-time signed request.
      "cache-control": "no-store",
      // No other site may put these pages in a frame (clickjacking the Allow button).
      "content-security-policy": "frame-ancestors 'none'",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
    },
  });
}

// Shared by both pages: post JSON to Better Auth with the signed flow attached,
// then follow the URL it returns.
const POST_HELPER = `
  const oauthQuery = location.search.slice(1);
  const show = (text) => { const e = document.getElementById("message"); e.textContent = text; };
  async function post(path, body) {
    const res = await fetch("/api/auth" + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(oauthQuery ? { ...body, oauth_query: oauthQuery } : body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { show(data.message || data.error_description || "Something went wrong. Try again."); return; }
    if (data.url) { location.href = data.url; return; }
    show("Done. You can close this tab.");
  }
`;

export function signInPage(): Response {
  return page(
    "Sign in",
    `<h1>Sign in to Stockroom</h1>
<p class="muted">An app (such as Claude or ChatGPT) wants to read your company's Stockroom sales data. Sign in first.</p>
<form id="form">
  <label id="name-row" hidden>Name <input id="name" autocomplete="name" maxlength="100"></label>
  <label>Email <input id="email" type="email" autocomplete="email" required></label>
  <label>Password <input id="password" type="password" autocomplete="current-password" minlength="8" required></label>
  <button id="submit" type="submit">Sign in</button>
</form>
<p><a href="#" id="toggle">New here? Create an account</a></p>
<p id="message" class="error" role="alert"></p>`,
    `${POST_HELPER}
  let signUp = false;
  document.getElementById("toggle").addEventListener("click", (e) => {
    e.preventDefault();
    signUp = !signUp;
    document.getElementById("name-row").hidden = !signUp;
    document.getElementById("name").required = signUp;
    document.getElementById("submit").textContent = signUp ? "Create account" : "Sign in";
    e.target.textContent = signUp ? "Have an account? Sign in" : "New here? Create an account";
  });
  document.getElementById("form").addEventListener("submit", (e) => {
    e.preventDefault();
    const email = document.getElementById("email").value;
    const password = document.getElementById("password").value;
    if (signUp) post("/sign-up/email", { name: document.getElementById("name").value, email, password });
    else post("/sign-in/email", { email, password });
  });`,
  );
}

export function consentPage(): Response {
  return page(
    "Allow access",
    `<h1>Allow <span id="client">this app</span>?</h1>
<p>It will be able to work with <strong>your company's</strong> Stockroom data as you: read customers, products and orders, create orders, and, if you're an admin, change company settings and invite or remove people.</p>
<p class="muted">Permissions requested: <span id="scopes"></span></p>
<p class="muted" id="destination-row" hidden>After you choose, you'll be sent back to <strong id="destination"></strong>. Only allow if that is the app you're connecting.</p>
<p class="error" id="loopback-warning" hidden>Warning: this sign-in goes to a program on <strong>this computer</strong> (a local address), not to a website. Any app running on this computer could be receiving it. Only allow if you started a local tool yourself, such as the MCP Inspector.</p>
<button id="allow">Allow</button> <button id="deny">Deny</button>
<p id="message" class="error" role="alert"></p>`,
    `${POST_HELPER}
  const params = new URLSearchParams(location.search);
  const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
  document.getElementById("scopes").textContent = params.get("scope") || "(none)";
  try {
    const destination = new URL(params.get("redirect_uri") || "").host;
    if (destination) {
      document.getElementById("destination").textContent = destination;
      document.getElementById("destination-row").hidden = false;
    }
    // Step 16 (risk R6): a loopback callback can be any program on this
    // computer, so it gets its own warning (the spec asks for one).
    const host = new URL(params.get("redirect_uri") || "").hostname;
    if (LOOPBACK_HOSTS.includes(host)) document.getElementById("loopback-warning").hidden = false;
  } catch {}
  // Show the app's registered name. It is self-chosen at registration, so it is
  // a hint, not proof of who the app is.
  fetch("/api/auth/oauth2/public-client?client_id=" + encodeURIComponent(params.get("client_id") || ""))
    .then((r) => (r.ok ? r.json() : null))
    .then((c) => { if (c && c.client_name) document.getElementById("client").textContent = c.client_name; })
    .catch(() => {});
  document.getElementById("allow").addEventListener("click", () => post("/oauth2/consent", { accept: true }));
  document.getElementById("deny").addEventListener("click", () => post("/oauth2/consent", { accept: false }));`,
  );
}

export function selectCompanyPage(): Response {
  return page(
    "Pick a company",
    `<h1>Which company?</h1>
<p class="muted">You belong to more than one Stockroom company. The app you're connecting will act in the one you pick, and only that one. To work in another later, reconnect the app and pick again.</p>
<form id="form"><div id="companies">Loading your companies...</div><button id="submit" type="submit" disabled>Continue</button></form>
<p id="message" class="error" role="alert"></p>`,
    `${POST_HELPER}
  const list = document.getElementById("companies");
  fetch("/api/auth/organization/list", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((orgs) => {
      list.textContent = "";
      orgs.forEach((o, i) => {
        const label = document.createElement("label");
        const radio = document.createElement("input");
        radio.type = "radio"; radio.name = "company"; radio.value = o.id; radio.checked = i === 0;
        radio.style.width = "auto";
        label.append(radio, " ", o.name);
        list.append(label);
      });
      document.getElementById("submit").disabled = orgs.length === 0;
    })
    .catch(() => show("Couldn't load your companies. Sign in again from the app."));
  document.getElementById("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const picked = document.querySelector("input[name=company]:checked");
    if (!picked) return;
    // 1) Make it the session's company (Better Auth checks you're a member).
    const res = await fetch("/api/auth/organization/set-active", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: picked.value }),
    });
    if (!res.ok) { show("You can't use that company. Pick another."); return; }
    // 2) Carry on with the signed connection request (consent comes next).
    post("/oauth2/continue", { postLogin: true });
  });`,
  );
}

export function acceptInvitationPage(): Response {
  return page(
    "Accept invitation",
    `<h1>Join a Stockroom company</h1>
<div id="signin" hidden>
  <p class="muted">Sign in with the email address the invitation was sent to.</p>
  <form id="form">
    <label>Email <input id="email" type="email" autocomplete="email" required></label>
    <label>Password <input id="password" type="password" autocomplete="current-password" minlength="8" required></label>
    <button type="submit">Sign in</button>
  </form>
  <p class="muted">No account yet? Create one in the app's sign-in page with this email first.</p>
</div>
<div id="invite" hidden>
  <p><strong id="inviter"></strong> invited you to join <strong id="company"></strong> as <strong id="role"></strong>.</p>
  <button id="accept">Accept</button>
</div>
<p id="message" class="error" role="alert"></p>`,
    `
  const show = (text) => { document.getElementById("message").textContent = text; };
  const id = new URLSearchParams(location.search).get("id") || "";
  async function load() {
    const session = await fetch("/api/auth/get-session").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!session || !session.user) { document.getElementById("signin").hidden = false; return; }
    document.getElementById("signin").hidden = true;
    const res = await fetch("/api/auth/organization/get-invitation?id=" + encodeURIComponent(id));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // Better Auth's reason: not yours, email not verified, expired or used.
      show((data.message || "This invitation can't be used.") + " You're signed in as " + session.user.email + ".");
      return;
    }
    document.getElementById("inviter").textContent = data.inviterEmail;
    document.getElementById("company").textContent = data.organizationName;
    document.getElementById("role").textContent = data.role;
    document.getElementById("invite").hidden = false;
  }
  document.getElementById("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await fetch("/api/auth/sign-in/email", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: document.getElementById("email").value, password: document.getElementById("password").value }),
    });
    if (!res.ok) { const d = await res.json().catch(() => ({})); show(d.message || "Sign-in failed."); return; }
    show(""); load();
  });
  document.getElementById("accept").addEventListener("click", async () => {
    const res = await fetch("/api/auth/organization/accept-invitation", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ invitationId: id }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { show(data.message || "Couldn't accept the invitation."); return; }
    document.getElementById("invite").hidden = true;
    const done = document.getElementById("message");
    done.className = "";
    done.textContent = "You've joined. To use this company in Claude or ChatGPT, disconnect and reconnect the Stockroom app there, and pick this company when asked.";
  });
  load();`,
  );
}

// ---- Upgrading (step 20) -----------------------------------------------------------

export type UpgradeView =
  | { kind: "offer"; name: string; cents: number; calls: number; current: string }
  | { kind: "sign-in"; message: string }
  | { kind: "refused"; message: string };

/** /upgrade. Every value on it is ours (the plans table or a fixed sentence), never typed by a user. */
export function upgradePage(view: UpgradeView, status: number): Response {
  if (view.kind === "refused") return page("Upgrade", `<h1>Upgrade your plan</h1><p class="error" role="alert">${view.message}</p>`, "", status);
  if (view.kind === "sign-in") {
    return page(
      "Upgrade",
      `<h1>Upgrade your plan</h1>
<p class="muted">${view.message}</p>
<form id="form">
  <label>Email <input id="email" type="email" autocomplete="email" required></label>
  <label>Password <input id="password" type="password" autocomplete="current-password" minlength="8" required></label>
  <button type="submit">Sign in</button>
</form>
<p id="message" class="error" role="alert"></p>`,
      `
  document.getElementById("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await fetch("/api/auth/sign-in/email", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: document.getElementById("email").value, password: document.getElementById("password").value }),
    });
    if (res.ok) { location.reload(); return; }
    const data = await res.json().catch(() => ({}));
    document.getElementById("message").textContent = data.message || "Sign-in failed.";
  });`,
      status,
    );
  }
  return page(
    "Upgrade",
    `<h1>Upgrade to ${view.name}</h1>
<p><strong>$${view.cents / 100}</strong> a month for your whole company, with ${view.calls.toLocaleString("en-US")} tool calls a month.</p>
<p class="muted">Your company is on the ${view.current} plan now. You pay on Stripe's page. This is a test: use Stripe's test card, never a real one.</p>
<button id="pay">Continue to payment</button>
<p id="message" class="error" role="alert"></p>`,
    `
  const button = document.getElementById("pay");
  button.addEventListener("click", async () => {
    button.disabled = true;
    const res = await fetch("/upgrade", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ link: new URLSearchParams(location.search).get("link") }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (res && res.ok && data.url) { location.href = data.url; return; }
    document.getElementById("message").textContent = data.message || "Something went wrong. Nothing was charged. Try again.";
    button.disabled = false;
  });`,
    status,
  );
}

/** Where Stripe sends the person afterwards. Neither page changes anything: only the webhook does. */
export function billingResultPage(paid: boolean): Response {
  return paid
    ? page("Payment sent", "<h1>Thank you</h1><p>Your plan changes when Stripe confirms the payment, usually within a minute. You can close this tab and go back to the chat.</p>", "")
    : page("Payment cancelled", "<h1>Nothing was charged</h1><p>Your plan hasn't changed. You can close this tab and go back to the chat.</p>", "");
}
