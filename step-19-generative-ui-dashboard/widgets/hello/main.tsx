// The "hello" screen: proves the widget pipeline end to end (React build ->
// one HTML file -> ui:// resource -> rendered by the host with whoami's result).
// It shows who the connection acts for. Every value comes from whoami's
// structuredContent, which the server built from the verified token, and is
// rendered as React text, so a name like "<img onerror=...>" shows as text.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { useToolResult } from "../shared/useToolResult";
import "../shared/base.css";

// The fields of whoami's outputSchema this screen uses (src/server.ts).
interface WhoAmI {
  name: string;
  email: string;
  company: string;
  role: "admin" | "member";
  tier: "shared" | "dedicated";
}

function Hello() {
  const { state } = useToolResult<WhoAmI>("StockroomHello");
  if (state.status === "connecting" || state.status === "waiting") return <p className="muted">Loading…</p>;
  if (state.status === "error") return <p className="error" role="alert">{state.message}</p>;
  const me = state.data;
  return (
    <section className="card" aria-label="Signed-in user">
      <h1 style={{ fontSize: "1.1rem", margin: "0 0 4px" }}>Hello, {me.name}</h1>
      <p style={{ margin: 0 }}>
        {me.role === "admin" ? "Admin" : "Member"} of <strong>{me.company}</strong>
      </p>
      <p className="muted" style={{ margin: "4px 0 0" }}>
        {me.email} · {me.tier === "dedicated" ? "dedicated database" : "shared database"}
      </p>
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Hello />
  </StrictMode>,
);
