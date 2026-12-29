// Times are stored in UTC, but a person must read their own company's date: at
// 00:43 in Karachi it is still yesterday in UTC. So every time that leaves the
// server, for a screen, a text answer or the model, goes through localTime.

/**
 * The same moment on the company's clock, with its offset:
 * "2026-12-29T19:43:00Z" in Asia/Karachi -> "2026-12-30T00:43:00+05:00".
 * The first 10 characters are the date to show.
 */
export function localTime(utc: string, timeZone: string): string {
  const at = new Date(utc);
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", timeZoneName: "longOffset",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
  } catch {
    return utc; // A zone this runtime doesn't know: UTC, and its "Z" says so.
  }
  const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, x.value]));
  const offset = p.timeZoneName!.replace("GMT", "") || "+00:00";
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${offset}`;
}

/** "2026-12-30T00:43:00+05:00" -> "2026-12-30" */
export const dayOf = (local: string) => local.slice(0, 10);
/** "2026-12-30T00:43:00+05:00" -> "2026-12-30 00:43" */
export const minuteOf = (local: string) => local.slice(0, 16).replace("T", " ");
