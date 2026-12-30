import { createHash } from "node:crypto";
import { structuredPatch } from "diff";
import { z } from "zod";
import { safePath, sensitive } from "../file-safety";
import { regular, parent } from "../agent/repository-index";
import type { ExecutionClaim } from "../ports/execution";
import type { FileDiff, RepositoryRevision } from "../api-contract";
import { MAX_FILE_DIFF_CHARS, MAX_TOTAL_DIFF_CHARS } from "../changes";
import {
  MAX_FILE_BYTES,
  RepositoryError,
  type RepositorySnapshot,
  type RepositoryTree,
} from "../ports/repository";

export const editSchema = z.strictObject({
  edits: z
    .array(
      z.strictObject({
        action: z.enum(["create", "replace", "delete", "rename"]),
        path: z.string().max(480),
        old_text: z.string().nullable().describe("Unique exact text for replace, otherwise null"),
        new_text: z
          .string()
          .nullable()
          .describe(
            "Replacement text, complete contents for create, destination path for rename, null for delete",
          ),
      }),
    )
    .min(1)
    .max(32),
});
export type Edits = z.infer<typeof editSchema>;
export const editablePath = (path: string) =>
  safePath(path) &&
  !/\p{Cs}/u.test(path) &&
  !/(?:^|\/)(?:\.agent-factory(?:\..*)?|\.gitmodules|\.gitattributes|node_modules|\.cache|coverage|dist|build|target|__pycache__|.*\.log)$/i.test(
    path,
  ) &&
  !/(?:^|\/)(?:node_modules|\.cache|coverage|dist|build|target|__pycache__|\.agent-factory)\//i.test(
    path,
  );
const pathType = z.string().refine(editablePath);

/** Why a batch was refused, in words for the model that sent it. */
export class EditError extends Error {}

function textProblem(path: string, text: string) {
  if (Buffer.byteLength(text) > MAX_FILE_BYTES)
    return `${path} would be larger than ${MAX_FILE_BYTES / 1024} KB.`;
  if (sensitive.test(text))
    return `${path} contains what looks like a credential. Files with credentials cannot be edited here.`;
  return `${path} is not plain text.`;
}
const textType = z
  .string()
  .refine(
    (s) =>
      !/\p{Cs}/u.test(s) &&
      Buffer.byteLength(s) <= MAX_FILE_BYTES &&
      !s.includes("\0") &&
      !sensitive.test(s),
  );
const file = z.strictObject({
  path: pathType,
  before: textType.nullable(),
  after: textType.nullable(),
  mode: z.enum(["100644", "100755"]),
  from: pathType.optional(),
});
export type Delta = z.infer<typeof file>;
export interface DraftContent {
  id: string;
  digest: string;
  files: Delta[];
}
export const draftContentSchema = z.strictObject({
  id: z.uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  files: z.array(file).max(80),
});
const MAX_DRAFT_BYTES = 2 * 1024 * 1024;
/** By their bytes, so that a draft has the same digest wherever it is made. */
const byPath = (a: { path: string }, b: { path: string }) =>
  Buffer.compare(Buffer.from(a.path), Buffer.from(b.path));

export function content(base: RepositoryRevision, id: string, files: Delta[]): DraftContent {
  z.uuid().parse(id);
  const data = z.array(file).max(80).parse(files).sort(byPath);
  if (
    new Set(data.map((f) => f.path)).size !== data.length ||
    data.some((f) => f.before === f.after) ||
    Buffer.byteLength(JSON.stringify(data)) > MAX_DRAFT_BYTES
  )
    throw new Error("Invalid draft");
  const digest = createHash("sha256")
    .update(JSON.stringify([base.provider, base.ref, base.sha, data]))
    .digest("hex");
  return { id, digest, files: data };
}
export function validateContent(base: RepositoryRevision, draft: DraftContent) {
  const actual = content(base, draft.id, draft.files);
  if (actual.digest !== draft.digest) throw new Error("Draft integrity failure");
  return actual;
}

/**
 * The draft for what a command left in the chat's workspace. A draft holds text
 * files within its size limits and outside generated directories. Anything else
 * stays in the live workspace only and is named in `skipped`.
 */
export function captureContent(
  base: RepositoryRevision,
  id: string,
  changes: { path: string; before: string | null; after: string | null; mode: string }[],
) {
  const files: Delta[] = [];
  const skipped: string[] = [];
  let bytes = 2;
  const ordered = [...changes].sort(byPath);
  for (const change of ordered) {
    if (change.before === change.after) continue;
    const parsed = file.safeParse(change);
    const size = parsed.success ? Buffer.byteLength(JSON.stringify(parsed.data)) + 1 : 0;
    if (!parsed.success || files.length >= 80 || bytes + size > MAX_DRAFT_BYTES) {
      skipped.push(change.path);
      continue;
    }
    bytes += size;
    files.push(parsed.data);
  }
  return { draft: content(base, id, files), skipped };
}

/** Predict the exact allowed bytes. The executor replays the batch before saving it. */
export async function propose(
  snapshot: RepositorySnapshot,
  previous: DraftContent | undefined,
  input: Edits,
  id: string,
  /** How the model names a file, for what it is told of one. */
  named = (path: string) => path,
) {
  const files = new Map(previous?.files.map((f) => [f.path, { ...f }]));
  async function get(path: string) {
    if (!editablePath(path)) throw new EditError("This path cannot be edited here.");
    const known = files.get(path);
    if (known) return known;
    let tree: RepositoryTree;
    try {
      tree = await snapshot.tree(parent(path), false);
    } catch (error) {
      // A new directory has no tree yet. Require proof of an absent ancestor.
      let dir = parent(path);
      while (dir) {
        const up = parent(dir);
        const ancestor = await snapshot.tree(up, false).catch(() => undefined);
        if (ancestor) {
          if (ancestor.truncated || ancestor.entries.some((e) => e.path === dir)) throw error;
          break;
        }
        dir = up;
      }
      if (!dir) throw error;
      tree = { entries: [], truncated: false };
    }
    const entry = tree.entries.find((e) => e.path === path);
    if (!entry && tree.truncated)
      throw new EditError(`The folder of ${named(path)} is too large to check whether it exists.`);
    if (entry && !regular(entry)) throw new EditError(`${named(path)} is not a regular file.`);
    const before = entry
      ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          await snapshot.blob(entry.id),
        )
      : null;
    const value: Delta = {
      path,
      before,
      after: before,
      mode: entry?.mode === "100755" ? "100755" : "100644",
    };
    files.set(path, value);
    return value;
  }
  async function apply({ path, action, old_text: old, new_text: next }: Edits["edits"][number]) {
    if (action !== "replace" && old !== null)
      throw new EditError(`old_text must be null for ${action}.`);
    if (action === "delete" && next !== null)
      throw new EditError("new_text must be null for delete.");
    const f = await get(path);
    if (action === "create") {
      if (f.after !== null)
        throw new EditError(`${named(path)} already exists. Read it, then change it with replace.`);
      if (next === null) throw new EditError("create needs new_text.");
      f.after = next;
    } else if (f.after === null) {
      throw new EditError(
        `${named(path)} does not exist.` +
          (action === "replace" ? " Use create for a new file." : ""),
      );
    } else if (action === "replace") {
      if (!old || next === null) throw new EditError("replace needs old_text and new_text.");
      const at = f.after.indexOf(old);
      if (at < 0)
        throw new EditError(
          `old_text was not found in ${named(path)}. Read the file and copy the exact text.`,
        );
      if (at !== f.after.lastIndexOf(old))
        throw new EditError(
          `old_text occurs more than once in ${named(path)}. Add surrounding text to make it unique.`,
        );
      f.after = f.after.replace(old, () => next);
    } else if (action === "delete") {
      f.after = null;
    } else {
      if (!next) throw new EditError("rename needs its destination path in new_text.");
      const dest = await get(next);
      if (dest.after !== null || dest.before !== null)
        throw new EditError(`${named(next)} already exists. Rename to an unused path.`);
      if (f.from || f.before !== null) dest.from = f.from ?? path;
      dest.after = f.after;
      dest.mode = f.mode;
      f.after = null;
    }
    for (const text of [f.before, f.after])
      if (!textType.nullable().safeParse(text).success)
        throw new EditError(textProblem(named(path), text!));
  }
  for (const [index, edit] of editSchema.parse(input).edits.entries()) {
    try {
      await apply(edit);
    } catch (error) {
      if (error instanceof EditError) error.message = `Edit ${index + 1}: ${error.message}`;
      throw error;
    }
  }
  return content(
    snapshot.revision,
    id,
    [...files.values()].filter((f) => f.before !== f.after),
  );
}

/** Replay a private edit from the pinned tree, without a checkout or a shell.
 * The prior draft is bound to the lease. Never accept proposed bytes on trust. */
export async function replayEdit(snapshot: RepositorySnapshot, claim: ExecutionClaim) {
  const { draft, proposal, edit, revision, repo, operation } = claim;
  if (
    !edit ||
    !proposal ||
    claim.baseline ||
    repo.scmProvider !== revision.provider ||
    snapshot.revision.provider !== revision.provider ||
    snapshot.revision.sha !== revision.sha ||
    snapshot.revision.ref !== revision.ref ||
    operation.command !== "Edit files" ||
    operation.cwd !== "." ||
    claim.draftRevision !== draft?.id ||
    claim.digest !== draft?.digest
  )
    throw new RepositoryError("blocked");
  const previous = draft && validateContent(revision, draft);
  const expected = validateContent(revision, proposal);
  const listings = new Map<string, RepositoryTree>();
  async function tree(dir: string) {
    let entries = listings.get(dir);
    if (!entries) {
      entries = await snapshot.tree(dir, false);
      listings.set(dir, entries);
    }
    return entries;
  }
  const replay = await propose({ ...snapshot, tree }, previous, edit, expected.id);
  if (
    replay.digest !== expected.digest ||
    replay.digest === previous?.digest ||
    (!previous && !replay.files.length)
  )
    throw new RepositoryError("blocked");

  // A Git tree cannot hold a file and descendants at the same path. Some
  // providers return an empty listing for non-directory paths.
  const paths = new Set(replay.files.map((f) => f.path));
  const directories = new Set<string>();
  for (const file of replay.files) {
    if (file.before !== null) continue;
    for (let dir = parent(file.path); dir && !directories.has(dir); dir = parent(dir)) {
      if (paths.has(dir)) throw new RepositoryError("blocked");
      directories.add(dir);
    }
  }
  const missing = new Set<string>();
  for (const dir of [...directories].sort()) {
    if (!missing.has(parent(dir))) {
      const listing = await tree(parent(dir));
      const entry = listing.entries.find((e) => e.path === dir);
      if (entry?.mode === "040000") continue;
      if (entry || listing.truncated) throw new RepositoryError("blocked");
    }
    missing.add(dir);
  }
  return replay.digest;
}

/** Layer after the provider cache. No unpublished bytes enter shared cache keys. */
export function overlay(snapshot: RepositorySnapshot, draft: DraftContent): RepositorySnapshot {
  const blobs = new Map<string, Buffer>();
  const additions = new Map<string, RepositoryTree["entries"][number]>();
  const changed = new Set<string>();
  for (const { path, after, mode } of validateContent(snapshot.revision, draft).files) {
    changed.add(path);
    if (after === null) continue;
    const id = createHash("sha256")
      .update(draft.id + ":" + path)
      .digest("hex");
    blobs.set(id, Buffer.from(after));
    additions.set(path, { path, id, mode, size: Buffer.byteLength(after) });
    for (let dir = parent(path); dir; dir = parent(dir))
      additions.set(dir, { path: dir, id, mode: "040000" });
  }
  return {
    revision: snapshot.revision,
    async tree(dir, recursive) {
      const entries = [...additions.values()].filter((e) =>
        recursive ? !dir || e.path.startsWith(dir + "/") : parent(e.path) === dir,
      );
      let tree: RepositoryTree;
      try {
        tree = await snapshot.tree(dir, recursive);
      } catch (e) {
        if (!entries.length) throw e;
        tree = { entries: [], truncated: true };
      }
      return {
        entries: [
          ...entries,
          ...tree.entries.filter((e) => !changed.has(e.path) && !additions.has(e.path)),
        ],
        truncated: tree.truncated,
      };
    },
    blob: async (id) => blobs.get(id) ?? snapshot.blob(id),
  };
}

export function draftDiff(after: Delta[], before: Delta[] = []): FileDiff[] {
  const a = new Map(before.map((f) => [f.path, f]));
  const b = new Map(after.map((f) => [f.path, f]));
  const paths = new Set([...a.keys(), ...b.keys()]);
  const differences = new Map<string, { left: string | null; right: string | null }>();
  for (const path of paths) {
    const base = (a.get(path) ?? b.get(path))!.before;
    const left = a.has(path) ? a.get(path)!.after : base;
    const right = b.has(path) ? b.get(path)!.after : base;
    if (left !== right) differences.set(path, { left, right });
  }
  const renames = new Map<string, string>();
  for (const [path, v] of differences) {
    if (v.left !== null) continue;
    const from =
      b.get(path)?.from ??
      [...differences].find(([, f]) => f.right === null && f.left === v.right)?.[0];
    if (from && differences.get(from)?.right === null && !renames.has(from))
      renames.set(from, path);
  }
  const result: FileDiff[] = [];
  let remaining = MAX_TOTAL_DIFF_CHARS;
  for (const [path, v] of differences) {
    if (renames.has(path)) continue;
    const oldPath = [...renames].find(([, dest]) => dest === path)?.[0] ?? null;
    const left = oldPath ? differences.get(oldPath)!.left : v.left;
    const patch = structuredPatch(path, path, left ?? "", v.right ?? "", undefined, undefined, {
      maxEditLength: 1500,
      timeout: 40,
    });
    const lines = patch?.hunks.flatMap((h) => [
      "@@ -" + h.oldStart + "," + h.oldLines + " +" + h.newStart + "," + h.newLines + " @@",
      ...h.lines,
    ]);
    const diff = lines?.join("\n");
    const count = (s: string | null) => (s ? s.split("\n").length - Number(s.endsWith("\n")) : 0);
    const show = diff !== undefined && diff.length <= Math.min(remaining, MAX_FILE_DIFF_CHARS);
    if (show) remaining -= diff.length;
    result.push({
      path,
      oldPath,
      binary: false,
      status: oldPath
        ? "renamed"
        : left === null
          ? "added"
          : v.right === null
            ? "deleted"
            : "modified",
      diff: show ? diff : null,
      additions: lines?.filter((l) => l.startsWith("+")).length ?? count(v.right),
      deletions: lines?.filter((l) => l.startsWith("-")).length ?? count(left),
    });
  }
  return result;
}
