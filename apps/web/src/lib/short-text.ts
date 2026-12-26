/** How long something took, such as "2m 5s". */
export function durationText(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

/** Cuts a title to one line. Sixty letters is what fits in the sidebar at its widest. */
export function shortTitle(title: string, limit = 60) {
  return title.length > limit ? title.slice(0, limit) + "…" : title;
}
