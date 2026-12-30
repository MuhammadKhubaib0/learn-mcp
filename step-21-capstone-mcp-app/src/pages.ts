// The pages a person sees outside the chat: sign in, pick a company, allow the
// app, and accept an invitation. Plain HTML with a few lines of script, no React.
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
// 8. /accept-invitation: the link's secret comes after "#", which the browser
//    never sends with the page request. The page posts it in the body when the
//    signed-in person presses Join (src/company-admin.ts checks it). The page
//    doesn't show which email was invited. Then they reconnect the app and pick
//    the new company.

const STYLE = `
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a1a; }
  h1 { font-size: 1.4rem; } label { display: block; margin-top: .8rem; }
  [hidden] { display: none !important; } a { color: #0b57d0; }
  input { width: 100%; padding: .5rem; box-sizing: border-box; margin-top: .2rem; }
  button { margin-top: 1rem; padding: .6rem 1rem; cursor: pointer; }
  .muted { color: #555; font-size: .9rem; } .error { color: #b00020; }
  @media (prefers-color-scheme: dark) { body { background: #161616; color: #eee; } .muted { color: #aaa; } a { color: #8ab4f8; } }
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
<p class="muted">An app (such as Claude or ChatGPT) wants to work with your company's Stockroom Inventory. Sign in first.</p>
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
<p>It will be able to work with <strong>your company's</strong> Stockroom Inventory as you, with the rights of your role. Managers can also invite and remove people and see the audit log.</p>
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
    // Risk R6: a loopback callback can be any program on this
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
  <p class="muted">Sign in with the email address your manager invited, or create an account with it.</p>
  <form id="form">
    <label id="name-row" hidden>Name <input id="name" autocomplete="name" maxlength="80"></label>
    <label>Email <input id="email" type="email" autocomplete="email" required></label>
    <label>Password <input id="password" type="password" autocomplete="current-password" minlength="8" required></label>
    <button id="submit" type="submit">Sign in</button>
  </form>
  <p><a href="#" id="toggle">New here? Create an account</a></p>
</div>
<div id="invite" hidden>
  <p>You're signed in as <strong id="me"></strong>. The invitation works only for the email it was made for.</p>
  <button id="accept">Join the company</button>
</div>
<p id="message" class="error" role="alert"></p>`,
    `
  const el = (id) => document.getElementById(id);
  const show = (text) => { el("message").textContent = text; };
  // Kept in memory, then taken out of the address bar and the browser's history.
  const secret = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  const send = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    .then(async (r) => ({ ok: r.ok, data: await r.json().catch(() => ({})) }))
    .catch(() => ({ ok: false, data: {} }));
  async function load() {
    if (!secret) { show("This link is incomplete. Copy the whole link, or ask your manager for a new one."); return; }
    const session = await fetch("/api/auth/get-session").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const signedIn = !!(session && session.user);
    el("signin").hidden = signedIn;
    el("invite").hidden = !signedIn;
    if (signedIn) el("me").textContent = session.user.email;
  }
  let signUp = false;
  el("toggle").addEventListener("click", (e) => {
    e.preventDefault();
    signUp = !signUp;
    el("name-row").hidden = !signUp;
    el("name").required = signUp;
    el("submit").textContent = signUp ? "Create account" : "Sign in";
    e.target.textContent = signUp ? "Have an account? Sign in" : "New here? Create an account";
  });
  el("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = { email: el("email").value, password: el("password").value };
    const res = signUp ? await send("/api/auth/sign-up/email", { ...body, name: el("name").value }) : await send("/api/auth/sign-in/email", body);
    if (!res.ok) { show(res.data.message || "Sign-in failed."); return; }
    show(""); load();
  });
  el("accept").addEventListener("click", async () => {
    const res = await send("/accept-invitation", { secret });
    if (!res.ok) { show(res.data.message || "Something went wrong. Nothing was changed. Try again."); return; }
    el("invite").hidden = true;
    el("message").className = "";
    show("You've joined " + res.data.company + " as " + res.data.role + ". In Claude or ChatGPT, connect the Stockroom app (disconnect it first if it is already there) and pick this company.");
  });
  load();`,
  );
}
