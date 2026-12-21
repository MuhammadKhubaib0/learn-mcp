// Local preview host for the widgets (npm run dev:widgets): loads a BUILT widget
// (widgets/dist/<name>/index.html, the same file the server serves) into an
// iframe and plays the host's part with ext-apps' own AppBridge, so the widget
// runs exactly as in Claude or ChatGPT, but with sample results and no sign-in.
// Try every state (data, empty, error, the hostile name, dark theme) here before
// trying the real clients (book: MCP Apps field guide F1, testing a page).
//
// One difference from a real host, on purpose: the iframe also gets
// allow-same-origin, so this page can LOOK INSIDE it and flag a widget that
// rendered the hostile customer name as HTML. Real hosts don't allow that.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { FIXTURES as ORDER_FIXTURES, FIXTURES_MORE, HOSTILE_NAME, previewCreateOrder, previewListOrders } from "./fixtures";

const FIXTURES = { ...ORDER_FIXTURES, ...FIXTURES_MORE } as typeof FIXTURES_MORE;

// Every built widget, as raw text, loaded only when chosen.
const BUILT = import.meta.glob<string>("../dist/*/index.html", { query: "?raw", import: "default" });

const frame = document.getElementById("frame") as HTMLIFrameElement;
const fixtureSelect = document.getElementById("fixture") as HTMLSelectElement;
const themeSelect = document.getElementById("theme") as HTMLSelectElement;
const log = document.getElementById("log") as HTMLDivElement;
const flags = document.getElementById("flags") as HTMLSpanElement;
frame.setAttribute("sandbox", "allow-scripts allow-same-origin");

for (const [id, f] of Object.entries(FIXTURES)) fixtureSelect.add(new Option(f.label, id));
const params = new URLSearchParams(location.search);
fixtureSelect.value = params.get("fixture") ?? "orders-page-1";
themeSelect.value = params.get("theme") === "dark" ? "dark" : "light";

function note(line: string) {
  // textContent, never HTML: the arguments may contain the hostile name.
  log.textContent = `${log.textContent}${line}\n`;
}

let bridge: AppBridge | null = null;

async function load() {
  const fixture = FIXTURES[fixtureSelect.value]!;
  const theme = themeSelect.value as "light" | "dark";
  document.body.classList.toggle("dark", theme === "dark");
  log.textContent = "";
  flags.textContent = "";
  await bridge?.close().catch(() => {});

  // The host listens BEFORE the widget loads, as real hosts do: the widget says
  // hello (ui/initialize) as soon as its script runs. The theme goes in the
  // options, because sending it before the widget has connected would fail.
  bridge = new AppBridge(null, { name: "Stockroom preview", version: "0.10.0" }, { serverTools: {} }, { hostContext: { theme, displayMode: "inline" } });
  // A fresh pretend create_order per load, so its idempotency memory starts empty.
  const createOrder = fixture.createMode ? previewCreateOrder(fixture.createMode) : null;
  // The widget calling a tool back (Next page...). A real host forwards this to
  // the server with the user's token; here a pretend server answers.
  bridge.oncalltool = async (call) => {
    note(`tools/call ${call.name} ${JSON.stringify(call.arguments ?? {})}`);
    if (call.name === "list_orders") return previewListOrders(call.arguments ?? {});
    if (call.name === "create_order" && createOrder) return createOrder(call.arguments ?? {});
    return { isError: true, content: [{ type: "text", text: `The preview has no ${call.name}.` }] };
  };
  // The widget telling the model something quietly (no new chat turn).
  bridge.onupdatemodelcontext = async (update) => {
    note(`ui/update-model-context ${JSON.stringify(update.content ?? [])}`);
    return {};
  };
  bridge.oninitialized = () => {
    void bridge!.sendToolResult(fixture.result);
  };
  await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
  // The BUILT file's exact bytes (Vite's dev server would rewrite an .html URL).
  const html = BUILT[`../dist/${fixture.widget}/index.html`];
  if (!html) {
    note(`No build for ${fixture.widget}: run npm run build:widgets first.`);
    return;
  }
  frame.srcdoc = await html();
}

// The hostile-name check: the name must appear as TEXT, and no element may come from it.
setInterval(() => {
  const doc = frame.contentDocument;
  if (!doc?.body) return;
  const images = doc.querySelectorAll("img").length;
  const ran = (frame.contentWindow as (Window & { __xss?: number }) | null)?.__xss === 1;
  const shownAsText = (doc.body.textContent ?? "").includes(HOSTILE_NAME);
  flags.textContent = `hostile name shown as text: ${shownAsText ? "yes" : "no"} · <img> elements: ${images} · script ran: ${ran ? "YES (bug!)" : "no"}`;
  flags.dataset.ok = String(!ran && images === 0);
}, 500);

fixtureSelect.addEventListener("change", () => void load());
themeSelect.addEventListener("change", () => void load());
void load();
