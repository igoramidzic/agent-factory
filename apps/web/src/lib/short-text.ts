/** How long something took, such as "2m 5s", or "45s" below one minute. */
export function durationText(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

/** Cuts a title to one line, "…" included. Sixty letters is what fits in the sidebar at its widest. */
export function shortTitle(title: string, limit = 60) {
  return title.length > limit ? title.slice(0, limit - 1) + "…" : title;
}
