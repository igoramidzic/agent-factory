/** Numbers, times, lists and names as people read them. */

const whole = new Intl.NumberFormat("en-US");
const short = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export const formatNumber = (value: number) => whole.format(value);
/** 1,284 in full, and 12.9K. */
export const formatShort = (value: number) =>
  Math.abs(value) < 10_000 ? whole.format(value) : short.format(value);

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
/** "$1.25". What is less than a cent is not nothing. */
export const formatDollars = (value: number) =>
  value > 0 && value < 0.01 ? "<$0.01" : dollars.format(value);

export const count = (value: number, one: string, many = one + "s") =>
  `${whole.format(value)} ${value === 1 ? one : many}`;

export function formatShare(part: number, all: number): string {
  if (!all || !part) return "0%";
  const share = (part / all) * 100;
  return share < 1 ? "<1%" : `${share < 10 ? Number(share.toFixed(1)) : Math.round(share)}%`;
}

/** A number stays on one line with its unit. */
const together = (text: string) => text.replaceAll(" ", "\u00a0");

/** "450 ms", "24 s", "3 min 20 s", "2 h 5 min", "4 days". */
export const formatDuration = (milliseconds: number) => together(duration(milliseconds));

/** To the minute, where seconds would only take room. */
export const formatMinutes = (milliseconds: number) =>
  formatDuration(milliseconds < 60_000 ? milliseconds : Math.round(milliseconds / 60_000) * 60_000);

function duration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "0 s";
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 60)
    return seconds < 10 ? `${Number((milliseconds / 1000).toFixed(1))} s` : `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return minutes < 10 && seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48)
    return hours < 10 && minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return `${Math.floor(hours / 24)} days`;
}

/** For a time that runs: it moves once a second, and not faster. */
export const formatRunning = (milliseconds: number) =>
  milliseconds < 1000 ? "0 s" : formatDuration(Math.floor(milliseconds / 1000) * 1000);

export function formatAgo(at: string, now: number): string {
  const passed = now - Date.parse(at);
  if (Number.isNaN(passed)) return "at an unknown time";
  return passed < 60_000 ? "just now" : `${formatSpan(passed)} ago`;
}

/** How long until then. */
export function formatUntil(at: string, now: number): string {
  const left = Date.parse(at) - now;
  if (left <= 0) return "now";
  return left < 60_000 ? `in ${Math.ceil(left / 1000)} s` : `in ${formatSpan(left)}`;
}

/** One unit is enough to tell how old something is. */
function formatSpan(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`;
}

export const formatTime = (at: string) =>
  new Date(at).toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

export const formatClock = (at: string | number) =>
  new Date(at).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

/** The day of a time where the viewer is: "31 Jan". */
export const formatDate = (at: string | number, more: Intl.DateTimeFormatOptions = {}) =>
  new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...more });

/** A day without a time, such as `2026-01-31`. */
export const formatDay = (day: string, more: Intl.DateTimeFormatOptions = {}) =>
  formatDate(day + "T12:00:00Z", { timeZone: "UTC", ...more });

/** Descriptions and summaries are plain text here, and some come with marks of Markdown. */
export const plain = (text: string) => text.replace(/\*\*|`/g, "").trim();

export const shortSha = (sha: string) => sha.slice(0, 8);
export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** `anthropic:claude-opus-5-6` without who serves it. */
export const shortName = (model: string) => model.slice(model.indexOf(":") + 1);
/** Whose model it is: what its full name has before the short one. */
export const providerOf = (model: string) =>
  model.slice(0, -shortName(model).length).replace(/:$/, "");

const and = new Intl.ListFormat("en-GB");
export const listOf = (names: string[]) => and.format(names);

export const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** "13 points", for a difference that is there. */
export const points = (by: number) =>
  by < 0.5 ? "less than a point" : count(Math.round(by), "point");
