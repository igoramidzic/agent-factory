import type { FileCitation } from "../api-contract";
import { parent, priority, type Entry } from "./repository-index";

/** Joins ranges that touch, so nearby excerpts of a file read as one. */
export function combineRanges(selected: (readonly [number, number])[]) {
  const merged: [number, number][] = [];
  for (const [start, end] of selected.sort(([a], [b]) => a - b)) {
    const last = merged.at(-1);
    if (last && last[1] + 1 >= start) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** "Run git status" names a command, not source to read. "Run the auth tests and fix them" may need both. */
export function commandRequest(prompt: string) {
  return (
    /^\s*(?:please\s+)?(?:re-?)?run\s+(?!(?:the|an?|all|any|every|some|my|our|your|its?|this|that|these|those)\b)[^\n]{1,200}\s*$/i.test(
      prompt,
    ) && !/\b(?:and|then)\b/i.test(prompt)
  );
}

/**
 * The files a message is probably about. A source file with a matching name and the entry
 * points beside it can often answer the opening question before the model looks around.
 */
export function previewPaths(prompt: string, paths: Entry[], prior: FileCitation[]) {
  const terms = Array.from(new Set(prompt.toLowerCase().match(/[a-z][a-z0-9]{3,}/g)))
    .filter(
      (t) =>
        !/^(?:what|where|when|which|this|that|with|from|have|your|file|code|show|does|would|about|more|repository|explain|please|through)$/.test(
          t,
        ),
    )
    .slice(0, 12);
  const relevant = paths.filter((e) => priority(e.path) > 0);
  const matches = relevant.filter((e) => {
    const stem = e.path.split("/").pop()!.split(".")[0]!.toLowerCase();
    return (
      stem.length >= 4 &&
      terms.some((t) => t.startsWith(stem) || (!prior.length && stem.startsWith(t)))
    );
  });
  const folder = matches[0] && parent(matches[0].path);
  const neighbors = relevant.filter(
    (e) =>
      parent(e.path) === folder &&
      /^(?:app|server|main|index|router)\./.test(e.path.split("/").pop()!),
  );
  const focus = matches[0]?.path.split("/").pop()!.split(".")[0]!.toLowerCase();
  const suggested = [...new Set([...matches.slice(0, 2), ...neighbors].map((e) => e.path))].slice(
    0,
    4,
  );
  const targets = [...new Set([...suggested, ...prior.map((c) => c.path)])].slice(0, 5);
  return { matches, neighbors, relevant, focus, suggested, targets, terms };
}
