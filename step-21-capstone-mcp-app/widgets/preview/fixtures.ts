// Sample tool results for the local preview (npm run dev:widgets), in the exact
// shape of the real tools' results. No real data. Empty until README prompt 5
// builds the screens.
export type ToolResult = { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
export interface Fixture {
  label: string;
  widget: string; // the folder under widgets/
  result: ToolResult;
}

// A product whose NAME is an HTML attack. A screen must show these characters as
// text; if one ever rendered it as HTML, an <img> element would appear and its
// onerror would set window.__xss (the preview flags both).
export const HOSTILE_NAME = `<img src=x onerror="window.__xss=1">`;

export const FIXTURES: Record<string, Fixture> = {};
