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

const STYLE = `
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a1a; }
  h1 { font-size: 1.4rem; } label { display: block; margin-top: .8rem; }
  input { width: 100%; padding: .5rem; box-sizing: border-box; margin-top: .2rem; }
  button { margin-top: 1rem; padding: .6rem 1rem; cursor: pointer; }
  .muted { color: #555; font-size: .9rem; } .error { color: #b00020; }
  @media (prefers-color-scheme: dark) { body { background: #161616; color: #eee; } .muted { color: #aaa; } }
`;

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Stockroom</title><style>${STYLE}</style></head>
<body>${body}<script>${script}</script></body></html>`;
  return new Response(html, {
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
<p>It will be able to read <strong>your company's</strong> sales data in Stockroom (customers, products and orders), as you. It can't change anything.</p>
<p class="muted">Permissions requested: <span id="scopes"></span></p>
<p class="muted" id="destination-row" hidden>After you choose, you'll be sent back to <strong id="destination"></strong>. Only allow if that is the app you're connecting.</p>
<button id="allow">Allow</button> <button id="deny">Deny</button>
<p id="message" class="error" role="alert"></p>`,
    `${POST_HELPER}
  const params = new URLSearchParams(location.search);
  document.getElementById("scopes").textContent = params.get("scope") || "(none)";
  try {
    const destination = new URL(params.get("redirect_uri") || "").host;
    if (destination) {
      document.getElementById("destination").textContent = destination;
      document.getElementById("destination-row").hidden = false;
    }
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
