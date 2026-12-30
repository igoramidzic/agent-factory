import { isUtf8 } from "node:buffer";
import { commitShaSchema } from "../api-contract";
import { safePath, sensitive } from "../file-safety";
import {
  MAX_FILE_BYTES,
  MAX_TREE_ENTRIES,
  RepositoryError,
  type RepositoryAccess,
  type RepositorySnapshot,
  type RepositoryTree,
} from "../ports/repository";

export type Entry = RepositoryTree["entries"][number];
export const regular = (entry: Entry) => entry.mode === "100644" || entry.mode === "100755";
export const parent = (path: string) => path.split("/").slice(0, -1).join("/");

export function priority(path: string) {
  if (
    /(?:^|\/)(?:node_modules|vendor|generated|target|build|dist|coverage|fixtures?|__snapshots__)(?:\/|$)|(?:\.min\.|\.lock$|lock\.(?:yaml|json)$|\.generated\.)/i.test(
      path,
    )
  )
    return -10;
  if (/(?:^|[./_-])(?:tests?|spec|__tests__)(?:[./_-]|$)/i.test(path)) return -2;
  return /\.(?:[cm]?[jt]sx?|py|go|java|kt|cs|rs|rb|php|cpp|c|swift|scala|sh|sql|vue|svelte)$/i.test(
    path,
  )
    ? 2
    : 0;
}

function decode(bytes: Uint8Array) {
  if (bytes.length > MAX_FILE_BYTES || bytes.includes(0) || !isUtf8(bytes))
    throw new RepositoryError("size");
  const text = Buffer.from(bytes)
    .toString()
    .replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" || c === "\t" ? c : ""));
  if (sensitive.test(text)) throw new RepositoryError("size");
  return text;
}

// Turn-local promises share work only within one cancellation/authorization scope.
// Failures are retryable. The service LRU holds immutable provider responses.
export function repositoryIndex(
  snapshot: RepositorySnapshot,
  access: RepositoryAccess,
  signal: AbortSignal,
  firstRead: () => void,
) {
  const trees = new Map<string, Promise<RepositoryTree>>();
  const files = new Map<string, Promise<string[]>>();
  const byPath = new Map<string, Entry>();
  const children = new Map<string, Entry[]>();
  let complete = false;
  let rowsLeft = 500_000;
  const inspected = new Set<string>();
  const metrics = access.metrics;
  let entriesLeft = MAX_TREE_ENTRIES * 3;
  let bytesLeft = 8 * 1024 * 1024;
  const hits = () => {
    if (metrics) metrics.cacheHits++;
  };
  function memo<T>(map: Map<string, Promise<T>>, key: string, load: () => Promise<T>) {
    signal.throwIfAborted();
    const old = map.get(key);
    if (old) {
      hits();
      return old;
    }
    const result = load().catch((e: unknown) => {
      map.delete(key);
      throw e;
    });
    map.set(key, result);
    return result;
  }
  const within = (path: string, dir: string, recursive: boolean) =>
    recursive ? !dir || path.startsWith(dir + "/") : parent(path) === dir;
  function fetchTree(path: string, recursive: boolean) {
    return memo(trees, (recursive ? "r" : "d") + path, async () => {
      if (entriesLeft <= 0) throw new RepositoryError("limit");
      // Leave a full listing for targeted lookups after recursive discovery.
      if (recursive && entriesLeft <= MAX_TREE_ENTRIES) throw new RepositoryError("discovery");
      const result = await snapshot.tree(path, recursive);
      signal.throwIfAborted();
      firstRead();
      const limit = Math.min(entriesLeft - (recursive ? MAX_TREE_ENTRIES : 0), MAX_TREE_ENTRIES);
      if (limit <= 0) throw new RepositoryError("discovery");
      const entries = result.entries
        .slice(0, limit)
        .filter(
          (e) =>
            (regular(e) || e.mode === "040000") &&
            safePath(e.path) &&
            within(e.path, path, recursive) &&
            commitShaSchema.safeParse(e.id).success,
        );
      entriesLeft -= entries.length;
      const truncated = result.truncated || result.entries.length > limit;
      if (!path && recursive && !truncated) {
        for (const entry of entries) {
          byPath.set(entry.path, entry);
          const folder = parent(entry.path);
          const siblings = children.get(folder) ?? [];
          siblings.push(entry);
          children.set(folder, siblings);
        }
        complete = true;
      }
      return { entries, truncated };
    });
  }
  async function tree(path: string, recursive = false) {
    // A complete recursive tree also answers every descendant listing. Never
    // infer absence from a truncated tree or a failed recursive request.
    if ((path || !recursive) && trees.has("r")) {
      const root = await trees.get("r")!.catch(() => undefined);
      if (root && !root.truncated) {
        hits();
        return {
          entries: recursive
            ? root.entries.filter((e) => within(e.path, path, true))
            : (children.get(path) ?? []),
          truncated: false,
        };
      }
    }
    return fetchTree(path, recursive);
  }
  async function find(path: string) {
    if (complete) {
      hits();
      return byPath.get(path);
    }
    const folder = parent(path);
    const listing = await tree(folder);
    const match = listing.entries.find((e) => e.path === path);
    if (match || !listing.truncated) return match;
    return (await tree(folder, true)).entries.find((e) => e.path === path);
  }
  const broad = new Set<string>();
  async function lines(entry: Entry, discovery = false) {
    if (!regular(entry)) throw new RepositoryError("blocked");
    if (entry.size !== undefined && entry.size > MAX_FILE_BYTES) throw new RepositoryError("size");
    if (discovery && !files.has(entry.id) && !broad.has(entry.id)) {
      if (broad.size >= 48) return undefined;
      broad.add(entry.id);
    }
    const rows = await memo(files, entry.id, async () => {
      if (bytesLeft <= 0 || files.size >= 160) throw new RepositoryError("limit");
      const bytes = await snapshot.blob(entry.id);
      signal.throwIfAborted();
      if (bytes.byteLength > bytesLeft) throw new RepositoryError("limit");
      bytesLeft -= bytes.byteLength;
      if (metrics) metrics.bytes += bytes.byteLength;
      const lines = decode(bytes).split("\n");
      if (lines.at(-1) === "") lines.pop();
      // Newline-heavy files can cost much more as arrays than as bytes.
      if (lines.length > rowsLeft) throw new RepositoryError("limit");
      rowsLeft -= lines.length;
      return lines;
    });
    inspected.add(entry.path);
    if (metrics) metrics.files = inspected.size;

    return rows;
  }
  return { tree, find, lines, has: (e: Entry) => files.has(e.id) };
}
