import {
  fileLines,
  filePath,
  type DocumentSource,
  type FileCitation,
  type RepositoryRevision,
} from "../api-contract";
import type { DraftContent } from "../pipeline/drafts";
import { inFolder } from "../pipeline/shared-checkout";

// The chat's own repositories are told apart by their folders. A double slash cannot occur in a
// path, so what the turn found elsewhere always requires the explicit name of its repository, even
// for a unique basename.
const qualified = ({ folder, repository, path }: FileCitation) =>
  folder ? inFolder(folder, path) : repository ? repository + "//" + path : path;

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

/** One of the chat's repositories, as far as citing its files goes. */
interface CitedPlace {
  name?: string | undefined;
  /** Empty when it is the only one. */
  folder: string;
  revision?: RepositoryRevision | undefined;
  drafts?: { current?: DraftContent | undefined } | undefined;
}

/**
 * What the chat cited before and still stands, as its files are named now: the chat may have had
 * more repositories then, or fewer.
 */
export const currentCitations = (
  previous: { citations: FileCitation[] } | undefined,
  places: readonly CitedPlace[],
): FileCitation[] =>
  (previous?.citations ?? []).flatMap(({ repository, folder: _, ...citation }) => {
    const place = places.find(
      ({ name, revision }) =>
        revision?.sha === citation.sha && (!repository || !name || repository === name),
    );
    if (!place || citation.discovery) return [];
    const { name, folder } = place;
    return [folder && name ? { ...citation, repository: name, folder } : citation];
  });

/** The draft that holds the file, if the chat changed it. */
function draftOf({ repository, folder = "", path }: FileCitation, places: readonly CitedPlace[]) {
  if (repository && !folder) return undefined;
  const draft = places.find((place) => place.folder === folder)?.drafts?.current;
  return draft?.files.some((file) => file.path === path) ? draft.id : undefined;
}

/** What a turn has read, to hold the files that a document names against. */
export interface ReadFiles {
  evidence: readonly FileCitation[];
  /** What earlier answers cited and still stands as it was. */
  earlier?: readonly FileCitation[];
  /** The files of the chat's repositories. Empty where nobody listed them. */
  knownPaths?: readonly string[] | undefined;
  places?: readonly CitedPlace[];
}

/** A file of the chat's own repositories by its path, also where their full name is before it. */
const byPath = (file: string, places: readonly CitedPlace[]) => {
  const place = places.find(({ name }) => name && file.startsWith(name + "//"));
  return place ? inFolder(place.folder, file.slice(place.name!.length + 2)) : file;
};

/**
 * Finds a file as evidence spells it. One named without its repository is found where only one of
 * them has it.
 */
function finder({ evidence, earlier = [], knownPaths = [], places = [] }: ReadFiles) {
  const seen = new Set([...knownPaths, ...[...evidence, ...earlier].map(qualified)]);
  return (file: string): string | undefined => {
    const path = byPath(filePath(file), places);
    if (seen.has(path)) return path;
    const others = [...seen].filter(
      (other) =>
        other.endsWith("//" + path) ||
        places.some(({ folder }) => folder && other === inFolder(folder, path)),
    );
    return others.length === 1 ? others[0] : undefined;
  };
}

/** The files that this turn has neither read nor seen listed, without their lines. */
export function unseenFiles(files: readonly string[], read: ReadFiles): string[] {
  const find = finder(read);
  return [...new Set(files.filter((file) => find(file) === undefined).map(filePath))];
}

/**
 * The lines behind each file, as far as they were read. One that names no lines stands for where
 * reading it began. A file that was not read, or not where it points, has no source.
 */
export function fileSources(files: readonly string[], read: ReadFiles): DocumentSource[] {
  const { evidence, earlier = [], places = [] } = read;
  // An older answer read the file before this chat changed it.
  const before = earlier.filter((c) => !c.draftRevision && !draftOf(c, places));
  const find = finder(read);
  return [...new Set(files)].flatMap((file) => {
    const path = find(file);
    const own = [...before, ...evidence].filter((c) => qualified(c) === path);
    const { sha } = own.at(-1) ?? {};
    const passages: FileCitation[] = [];
    for (const range of own
      .filter((c) => c.sha === sha)
      .sort((a, b) => a.startLine - b.startLine)) {
      const last = passages.at(-1);
      if (last && range.startLine <= last.endLine + 1)
        last.endLine = Math.max(last.endLine, range.endLine);
      else passages.push({ ...range });
    }
    const named = fileLines(file);
    const [best] = !named
      ? passages
      : passages
          .map((c) => ({
            ...c,
            startLine: Math.max(c.startLine, named.start),
            endLine: Math.min(c.endLine, named.end),
          }))
          .filter((c) => c.startLine <= c.endLine)
          .sort((a, b) => b.endLine - b.startLine - (a.endLine - a.startLine));
    if (!best) return [];
    const draftRevision = draftOf(best, places);
    return [{ file, citation: { ...best, ...(draftRevision && { draftRevision }) } }];
  });
}

/**
 * What an answer cites, and the wider list of pointers that the next turn starts from. The
 * source line is held against the same evidence as the files the answer itself mentions. It may
 * name the chat's own repositories in full, as it names others.
 */
export function answerCitations(
  { text, sources }: { text: string; sources?: string },
  {
    evidence,
    knownPaths,
    places,
  }: { evidence: FileCitation[]; knownPaths?: string[]; places: readonly CitedPlace[] },
  earlier: FileCitation[],
) {
  const line = sources?.replace(/[^\s(`[*>]+/gu, (part) => byPath(part, places));
  const answer = citedAnswer(line || text, evidence, knownPaths);
  const citations = sources ? answer.citations.slice(0, 3) : answer.citations;
  for (const citation of citations) {
    const draftRevision = draftOf(citation, places);
    if (draftRevision) citation.draftRevision = draftRevision;
  }
  const place = (c: FileCitation) =>
    JSON.stringify([c.repository, c.sha, c.path, c.startLine, c.endLine]);
  const references = [...citations, ...earlier]
    .filter((c, i, all) => all.findIndex((other) => place(other) === place(c)) === i)
    .slice(0, 64);
  return { text: sources ? text : answer.text, citations, references };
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
