/** How people read the ID of a model. */

/** What the names of models begin with that the Claude Code of this machine answers for. */
export const CLAUDE_CODE = "claude-code:";

const WORDS: Record<string, string> = { gpt: "GPT", ai: "AI" };

/** `vertex:claude-sonnet-4-5@20250929` reads as `Claude Sonnet 4.5`. */
export function modelName(id: string): string {
  const bare = (id.slice(id.indexOf(":") + 1).split("@")[0] ?? "").split("/").pop() ?? "";
  const words: string[] = [];
  for (const part of bare.split(/[-_\s]+/)) {
    if (!part || /^\d{8}$/.test(part) || part === "latest") continue;
    const previous = words.at(-1);
    // Version numbers come split by dashes: 4-5 is 4.5, but a date is dropped above.
    if (/^\d{1,2}$/.test(part) && previous && /(?:^|-)\d+(?:\.\d+)*$/.test(previous)) {
      words[words.length - 1] = `${previous}.${part}`;
    } else if (/^\d/.test(part) && previous === "GPT") {
      words[words.length - 1] = `GPT-${part}`;
    } else {
      const known = WORDS[part.toLowerCase()];
      words.push(known ?? (/^[a-z]+$/i.test(part) ? part[0]!.toUpperCase() + part.slice(1) : part));
    }
  }
  return words.join(" ") || id;
}

/**
 * Display names for every ID, with the provider added where two would read the same, and the whole
 * ID where even that does not tell them apart, as for two dates of one model.
 */
export function modelNames(ids: readonly string[]): Map<string, string> {
  const unique = [...new Set(ids)];
  const provided = (id: string) =>
    id.includes(":") ? `${modelName(id)} (${id.slice(0, id.indexOf(":"))})` : modelName(id);
  return new Map(
    unique.map((id) => {
      const alone = (nameOf: (id: string) => string) =>
        unique.every((other) => other === id || nameOf(other) !== nameOf(id));
      return [id, [modelName, provided].find(alone)?.(id) ?? id];
    }),
  );
}
