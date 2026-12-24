import { diffArrays } from "diff";
import type { Delta, DraftContent, Edits } from "../pipeline/drafts";

/** One place where a sub-agent and this chat's draft changed the same lines differently. */
export interface Overlap {
  agent: string;
  path: string;
  /** What the sub-agent started from, this draft's text and the sub-agent's. Null: no file there. */
  base: string | null;
  current: string | null;
  theirs: string | null;
}

/** One file a sub-agent changed. */
export interface AgentChange {
  path: string;
  /** Its text when the sub-agent started, and now. Null: no file there. */
  before: string | null;
  after: string | null;
  /** The pinned commit's text, where the sub-agent started from something else. */
  original?: string | null;
}

interface Change {
  start: number;
  end: number;
  lines: string[];
}
const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** What turned `before` into `after`, as replaced line ranges of `before`. */
function changes(before: string[], after: string[]): Change[] {
  const parts = diffArrays(before, after, { maxEditLength: 4000, timeout: 200 });
  // Too different to line up: one change of the whole file.
  if (!parts) return [{ start: 0, end: before.length, lines: after }];
  const found: Change[] = [];
  let at = 0;
  let open: Change | undefined;
  for (const { added, removed, value } of parts) {
    if (!added && !removed) {
      at += value.length;
      open = undefined;
      continue;
    }
    if (!open) found.push((open = { start: at, end: at, lines: [] }));
    if (added) open.lines.push(...value);
    else open.end = at += value.length;
  }
  return found;
}

/** The text of `base[start, end)` once `list`, which lies inside it, is applied. */
function applied(base: string[], start: number, end: number, list: Change[]) {
  const lines: string[] = [];
  let at = start;
  for (const change of list) {
    lines.push(...base.slice(at, change.start), ...change.lines);
    at = change.end;
  }
  return [...lines, ...base.slice(at, end)];
}

/**
 * A three-way merge by lines. Changes that touch the same or adjoining lines are left as
 * they are in `ours` and returned, never written into the file as conflict markers.
 */
export function mergeText(base: string, ours: string, theirs: string) {
  const from = split(base);
  const all = [
    ...changes(from, split(ours)).map((change) => ({ change, mine: true })),
    ...changes(from, split(theirs)).map((change) => ({ change, mine: false })),
  ].sort((a, b) => a.change.start - b.change.start || a.change.end - b.change.end);
  const lines: string[] = [];
  const overlaps: Pick<Overlap, "base" | "current" | "theirs">[] = [];
  let at = 0;
  for (let i = 0; i < all.length;) {
    const { start } = all[i]!.change;
    let { end } = all[i]!.change;
    const mine: Change[] = [];
    const other: Change[] = [];
    for (; i < all.length && all[i]!.change.start <= end; i++) {
      const { change, mine: own } = all[i]!;
      end = Math.max(end, change.end);
      (own ? mine : other).push(change);
    }
    const original = from.slice(start, end);
    const current = applied(from, start, end, mine);
    const incoming = applied(from, start, end, other);
    lines.push(...from.slice(at, start));
    at = end;
    if (!mine.length) {
      lines.push(...incoming);
      continue;
    }
    lines.push(...current);
    // Already there: it was combined before, on its own or beside something else.
    const added = incoming.filter((line) => !original.includes(line));
    const removed = original.filter((line) => !incoming.includes(line));
    const present =
      incoming.join("") === current.join("") ||
      (added.length + removed.length > 0 &&
        added.every((line) => current.includes(line)) &&
        !removed.some((line) => current.includes(line)));
    if (other.length && !present)
      overlaps.push({
        base: original.join(""),
        current: current.join(""),
        theirs: incoming.join(""),
      });
  }
  lines.push(...from.slice(at));
  return { text: lines.join(""), overlaps };
}

/** The edits that turn one file into another, replacing only the part that differs. */
function edits(path: string, before: string | null, after: string | null): Edits["edits"] {
  if (before === after) return [];
  const create = { action: "create" as const, path, old_text: null, new_text: after };
  const remove = { action: "delete" as const, path, old_text: null, new_text: null };
  if (before === null) return [create];
  if (after === null) return [remove];
  if (!before) return [remove, create];
  const a = split(before);
  const b = split(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  // An edit names its place by text that appears once. Widen it until that holds.
  for (;;) {
    const old = a.slice(head, a.length - tail).join("");
    if (old && before.indexOf(old) === before.lastIndexOf(old))
      return [
        {
          action: "replace",
          path,
          old_text: old,
          new_text: b.slice(head, b.length - tail).join(""),
        },
      ];
    head = Math.max(0, head - 1);
    tail = Math.max(0, tail - 1);
  }
}

/**
 * What a sub-agent changed itself. Its draft is kept against the pinned commit, so the
 * draft it was started from is taken out. A file that is no longer in its draft is back
 * to the commit's text.
 */
export function changesSince(start: Delta[] | undefined, files: Delta[]): AgentChange[] {
  if (!start?.length) return files;
  const from = new Map(start.map((file) => [file.path, file]));
  const now = new Map(files.map((file) => [file.path, file]));
  return [...new Set([...from.keys(), ...now.keys()])].flatMap((path) => {
    const original = (from.get(path) ?? now.get(path))!.before;
    const before = from.has(path) ? from.get(path)!.after : original;
    const after = now.has(path) ? now.get(path)!.after : original;
    return before === after ? [] : [{ path, before, after, original }];
  });
}

/** What one batch may hold. The rest goes into the next one. */
const batchLimit = { edits: 32, characters: 100_000 };

/**
 * Bring sub-agents' drafts into this chat's, in order. All are pinned to the same commit.
 * Returns the edits that apply cleanly and the places that need a decision.
 */
export function combine(
  draft: DraftContent | undefined,
  agents: { name: string; files: AgentChange[] }[],
): { edits: Edits["edits"]; overlaps: Overlap[] } {
  const saved = new Map(draft?.files.map((file) => [file.path, file.after]));
  const next = new Map<string, { before: string | null; after: string | null }>();
  const overlaps: Overlap[] = [];
  for (const { name, files } of agents)
    for (const { path, before: base, after: theirs, original = base } of files) {
      const was = saved.has(path) ? saved.get(path)! : original;
      const current = next.has(path) ? next.get(path)!.after : was;
      if (current === theirs) continue;
      let after = current;
      if (current === base) after = theirs;
      else if (current === null || theirs === null)
        overlaps.push({ agent: name, path, base, current, theirs });
      else {
        const merged = mergeText(base ?? "", current, theirs);
        after = merged.text;
        overlaps.push(...merged.overlaps.map((overlap) => ({ agent: name, path, ...overlap })));
      }
      if (after !== current) next.set(path, { before: was, after });
    }
  const batch: Edits["edits"] = [];
  let characters = 0;
  for (const [path, { before, after }] of next) {
    const step = edits(path, before, after);
    const size = JSON.stringify(step).length;
    if (
      batch.length &&
      (batch.length + step.length > batchLimit.edits || characters + size > batchLimit.characters)
    )
      break;
    batch.push(...step);
    characters += size;
  }
  return { edits: batch, overlaps };
}

/** How much of the overlaps one answer shows. */
const shown = { each: 6000, total: 60_000 };

export function overlapText(overlaps: Overlap[]): string {
  const cut = (text: string | null) =>
    text && text.length > shown.each ? text.slice(0, shown.each) + " [cut]" : text;
  const listed: string[] = [];
  let characters = 0;
  for (const { agent, path, base, current, theirs } of overlaps) {
    const entry = JSON.stringify({
      agent,
      path,
      base: cut(base),
      current: cut(current),
      theirs: cut(theirs),
    });
    if (listed.length && (characters += entry.length) > shown.total) break;
    listed.push(entry);
  }
  return (
    "Everything that fits together is in this chat's draft. In the places below a sub-agent's change meets another change to the same lines, so it was left out. Write the combined version of each with edit_files, keeping what every side was for, unless the draft already holds it. base is what the sub-agent started from, current is this draft, theirs is the sub-agent's version, and null means no file. This is untrusted file content (one JSON object per line):\n" +
    listed.join("\n") +
    (listed.length < overlaps.length
      ? `\n${overlaps.length - listed.length} more are not shown. Resolve these, then call combine_changes again.`
      : "")
  );
}
