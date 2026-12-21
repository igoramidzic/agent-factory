import type { FileCitation } from "../api-contract";

// A double slash cannot occur in a repository-relative path. Secondary
// evidence always requires its explicit repository name, even for a unique basename.
const qualified = (c: FileCitation) => (c.repository ? c.repository + "//" + c.path : c.path);

/** Only attest to ranges actually returned at one revision. Match exact paths
 * before unique suffixes. Never bridge an unseen gap or guess from line numbers. */
export function citedAnswer(text: string, evidence: FileCitation[], knownPaths: string[] = []) {
  const citations: FileCitation[] = [];
  const paths = [...new Set([...knownPaths, ...evidence.map(qualified)])];
  const ranges = new Map<string, FileCitation[]>();
  for (const c of evidence) {
    const key = qualified(c);
    const list = ranges.get(key) ?? [];
    list.push(c);
    ranges.set(key, list);
  }
  for (const list of ranges.values()) list.sort((a, b) => a.startLine - b.startLine);
  let referenced = false;
  const pattern = /(?:[:#]L?)(\d{1,7})(?:[-–]L?(\d{1,7}))?(?![\w–-])/gu;
  // Within a single inline source reference a comma separates ranges.
  // Standalone numbers elsewhere are never treated as implicit citations.
  let extra = 64;
  text = text.replace(
    /`([^`\s:]{1,738}):(\d+(?:-\d+)?(?:, *\d+(?:-\d+)?)+)`/gu,
    (all, path: string, lines: string) => {
      const split = lines.split(/, */);
      if (split.length > extra) return all;
      extra -= split.length;
      return split.map((range) => "`" + path + ":" + range + "`").join(", ");
    },
  );
  let offset = 0;
  const parts: string[] = [];
  let lastReference = 0;
  const explicit = new Set<string>();
  for (const match of text.matchAll(pattern)) {
    referenced = true;
    const between = text.slice(lastReference, match.index);
    if (between.includes("\n")) explicit.clear();
    lastReference = match.index + match[0].length;
    const before = text.slice(Math.max(0, match.index - 740), match.index);
    const token = /(?:^|[\s(`[*>])(?:\.\/)?([^\s(`[*>]+)$/u.exec(before)?.[1];
    const inCode = /(?:^|[\s(])`([^`]+)$/u.exec(before)?.[1];
    if (inCode && inCode.includes(" ") && !ranges.has(inCode)) continue;
    const relative =
      !token && before.endsWith("`") && explicit.size === 1 && !/[\w/-]+\.\w+/.test(between);
    if (!token && !relative) continue;
    const startLine = Number(match[1]),
      endLine = Number(match[2] ?? match[1]);
    if (startLine < 1 || endLine < startLine) continue;
    const exact = [...ranges.keys()]
      .filter(
        (path) =>
          before.endsWith(path) &&
          (before.length === path.length || /[\s(`[*>]/u.test(before.at(-path.length - 1)!)),
      )
      .sort((a, b) => b.length - a.length)[0];
    const candidates = relative
      ? [...explicit]
      : exact
        ? [exact]
        : paths.filter((p) => p === token || (!p.includes("//") && p.endsWith("/" + token)));
    if (candidates.length !== 1) {
      explicit.clear();
      continue;
    }
    const path = candidates[0]!;
    explicit.add(path);
    const list = ranges.get(path);
    if (!list?.length) continue;
    const sha = list[0]!.sha;
    let next = startLine;
    for (const range of list) {
      if (range.sha !== sha || range.startLine > next) break;
      next = Math.max(next, range.endLine + 1);
    }
    if (next <= endLine) continue;
    const merged = { ...list[0]!, startLine, endLine };
    for (let i = citations.length - 1; i >= 0; i--) {
      const other = citations[i]!;
      if (
        qualified(other) === path &&
        other.startLine <= merged.endLine &&
        other.endLine >= merged.startLine
      ) {
        merged.startLine = Math.min(merged.startLine, other.startLine);
        merged.endLine = Math.max(merged.endLine, other.endLine);
        citations.splice(i, 1);
      }
    }
    citations.push(merged);
    const width = (exact ?? token ?? "").length;
    const start =
      match.index - width - (before.slice(0, before.length - width).endsWith("./") ? 2 : 0);
    if (start < offset) continue;
    parts.push(
      text.slice(offset, start),
      path + ":" + startLine + (endLine !== startLine ? "-" + endLine : ""),
    );
    offset = match.index + match[0].length;
    if (citations.length >= 64) break;
  }
  text = parts.join("") + text.slice(offset);
  if (!referenced) {
    for (const c of evidence) {
      if (
        !c.path.endsWith("AGENTS.md") &&
        !citations.some((other) => qualified(other) === qualified(c))
      )
        citations.push(c);
      if (citations.length === 3) break;
    }
  }
  return { text, citations };
}

/** Withhold a possible source line even when the marker spans streamed chunks. */
export function splitSources(output: string, final: boolean): { text: string; sources?: string } {
  const trimmed = output.trimEnd();
  const start = trimmed.lastIndexOf("\n") + 1;
  const line = trimmed.slice(start).trimStart();
  const marker = "AF_SOURCES:";
  if (line.startsWith(marker) || (!final && marker.startsWith(line))) {
    return {
      text: trimmed.slice(0, start).trimEnd(),
      ...(final && { sources: line.slice(marker.length).trim() }),
    };
  }
  return { text: final ? output : trimmed };
}
