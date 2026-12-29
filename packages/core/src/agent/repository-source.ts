import { isUtf8 } from "node:buffer";
import { z } from "zod";
import {
  repositoryRevisionSchema,
  TOOL_OUTPUT,
  type DiscoveryRepository,
  type FileCitation,
  type RepositoryTool,
  type RepositoryToolActivity,
  type ToolDetail,
} from "../api-contract";
import { FILES_ONLY } from "../chat";
import { safePath, sensitive } from "../file-safety";
import { overlay } from "../pipeline/drafts";
import { inFolder } from "../pipeline/shared-checkout";
import {
  MAX_FILE_BYTES,
  readErrors,
  readLimits,
  RepositoryError,
  type RepositoryAccess,
  type RepositoryMetrics,
  type RepositorySnapshot,
} from "../ports/repository";
import type { ConversationOptions, ToolOutput } from "./loop";
import { parent, priority, regular, repositoryIndex, type Entry } from "./repository-index";
import { combineRanges, commandRequest, previewPaths } from "./repository-preview";

export const pathInput = z.string().max(480);
const directory = z.strictObject({
  path: pathInput.default("").describe("Relative directory. Use an empty string for root."),
});
const search = directory.extend({ query: z.string().trim().min(1).max(128) });

/** The tools that read files. They are the same for every repository a turn can reach. */
export const readers = {
  read_file: {
    description:
      "Read numbered lines of a file, with the AGENTS.md guidance that applies to it. startLine and endLine count from 1 and are inclusive, null for the whole file. Up to 400 lines. Read a file in one call rather than in pieces.",
    schema: z.strictObject({
      path: pathInput,
      startLine: z.number().int().positive().nullable().default(null),
      endLine: z.number().int().positive().nullable().default(null),
    }),
  },
  list_files: {
    description:
      "List files and child directories, up to 100. Set recursive to list every file below the directory in one call, up to 400, source first: prefer that to walking directories one at a time.",
    schema: directory.extend({
      recursive: z.boolean().default(false).describe("Every file below the directory"),
    }),
  },
  search_files: {
    description: "Find files by a part of their path, in any case. Up to 40 results.",
    schema: search,
  },
  search_code: {
    description:
      "Find literal text in one file, or in up to 16 likely files below a directory. Only a file path covers everything. Up to 40 lines, context included.",
    schema: search.extend({
      path: pathInput.default("").describe("File or directory, empty for root"),
    }),
  },
  read_instructions: {
    description: "Read the AGENTS.md files of a directory and the directories above it.",
    schema: directory,
  },
} as const;
export type Reader = keyof typeof readers;

export const validPath = (path: string) => {
  if (!safePath(path)) throw new RepositoryError("blocked");
  return path;
};
const dir = (path: string) => (path === "" || path === "." ? "" : validPath(path));
export const REVISION_CHANGED =
  "Revision changed. Previous answers are historical only. Verify current claims afresh.";
const partial = "\n[Partial results. Narrow the directory or line range.]";

export function decode(bytes: Uint8Array) {
  if (bytes.length > MAX_FILE_BYTES || bytes.includes(0) || !isUtf8(bytes))
    throw new RepositoryError("size");
  const text = Buffer.from(bytes)
    .toString()
    .replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" || c === "\t" ? c : ""));
  if (sensitive.test(text)) throw new RepositoryError("size");
  return text;
}

/** What one turn may read, across all of its repositories. */
export interface ReadBudget {
  calls: number;
  remaining: number;
  discoveries: number;
  discoveryLeft: number;
  /** Something could not be read without the person's account. */
  disconnected: boolean;
}

/** What a step returns to the model, and what of it people can open in the chat. */
export type Result = string | { content: string; shown: string };
/** Runs one step of a turn: shows it beside the work, counts it and turns errors into words. */
export type Track = (
  tool: RepositoryTool,
  summary: string,
  work: (ranges: FileCitation[]) => Promise<Result>,
  options?: {
    /** What it was given, for people. Unsafe parts are left out here. */
    detail?: ToolDetail | undefined;
    failure?: (error: unknown) => string;
    /** The service's own setup. Shown only when it fails. */
    background?: boolean;
  },
) => Promise<ToolOutput>;

/** What a reading tool was given. Its lines are null for a whole file. */
export const detailOf = (args: {
  path: string;
  query?: string;
  startLine?: number | null;
  endLine?: number | null;
}): ToolDetail => ({
  path: args.path.replace(/^\.?\/?$/, "").replace(/(.)\/$/, "$1"),
  query: args.query,
  startLine: args.startLine ?? undefined,
  endLine: args.endLine ?? undefined,
});

/** Only what is safe to keep in the chat's history. */
function safeDetail({
  repository,
  path,
  paths,
  query,
  startLine,
  endLine,
}: ToolDetail): ToolDetail {
  const shown = paths?.filter(safePath);
  return {
    ...(repository && { repository }),
    ...(path && safePath(path) && { path }),
    ...(shown?.length && { paths: shown }),
    ...(query && !sensitive.test(query) && !/[\p{Cc}\p{Cf}]/u.test(query) && { query }),
    ...(startLine && { startLine }),
    ...(endLine && { endLine }),
  };
}

/** The start of an output, up to the end of a line. */
function excerptOf(text: string) {
  // Checked whole, so that no credential is cut into something that passes.
  if (sensitive.test(text)) return undefined;
  if (text.length <= TOOL_OUTPUT) return text.trimEnd() || undefined;
  const start = text.slice(0, TOOL_OUTPUT);
  return start.slice(0, start.lastIndexOf("\n") + 1 || TOOL_OUTPUT).trimEnd() + "\n…";
}

/** Reads of one repository at one commit, with whatever draft lies over it. */
function fileAccess(options: {
  snapshot: RepositorySnapshot;
  repository: RepositoryAccess;
  signal: AbortSignal;
  firstRead: () => void;
  /** Guidance the model already has is not repeated beside a file. */
  shown: (path: string) => boolean;
  at: (path: string) => string;
}) {
  const { snapshot, repository, signal, firstRead, shown, at } = options;
  const { sha } = snapshot.revision;
  const index = repositoryIndex(snapshot, repository, signal, firstRead, safePath, decode);
  const { tree, lines, find } = index;

  async function discover(folder: string) {
    try {
      return await tree(folder, true);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof RepositoryError) throw error;
      // Oversized recursive responses can exceed the transport buffer.
      // Show the shallow level as partial, keeping the same commit.
      return { ...(await tree(folder)), truncated: true };
    }
  }
  function excerpt(
    ranges: FileCitation[],
    path: string,
    rows: string[],
    start: number,
    end: number,
    max: number,
  ) {
    if (end < start || start > rows.length) throw new RepositoryError("range");
    let text = at(path) + "\n";
    let next = start;
    for (; next <= Math.min(rows.length, end, start + 399); next++) {
      const line = next + ": " + rows[next - 1] + "\n";
      if (text.length + line.length > max) break;
      text += line;
    }
    if (next === start) throw new RepositoryError("size");
    ranges.push({ path, startLine: start, endLine: next - 1, sha });
    return text + (next <= Math.min(end, rows.length) ? partial : "");
  }
  async function instructions(path: string, ranges: FileCitation[], automatic = false) {
    let text = "";
    for (let current = path; ; current = parent(current)) {
      const file = current ? current + "/AGENTS.md" : "AGENTS.md";
      if (!automatic || (!shown(file) && !ranges.some((c) => c.path === file))) {
        const entry = await find(file);
        if (entry && regular(entry)) {
          const rows = await lines(entry);
          if (rows?.length)
            text = excerpt(ranges, file, rows, 1, rows.length, 4000 - text.length) + "\n" + text;
        }
      }
      if (!current || text.length >= 3400) break;
    }
    return text || (automatic ? "" : "No applicable AGENTS.md found in the inspected directories.");
  }
  return { sha, signal, index, tree, lines, find, discover, excerpt, instructions, at };
}
type Files = ReturnType<typeof fileAccess>;

const SETUP_FILES =
  /^(?:package\.json|pyproject\.toml|requirements(?:-dev)?\.txt|setup\.py|Pipfile|global\.json|Directory\.Packages\.props|.+\.(?:[cf]sproj|vbproj)|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(?:\.kts)?|\.agent-factory\.yml|\.nvmrc|\.node-version|\.python-version|README\.md)$/i;
const LOCKFILES =
  /^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|packages\.lock\.json|.+\.(?:slnx?|lockb?))$/i;

/** Manifests at the root, in part. Lockfiles can be enormous, so those are only named. */
async function setupPreview(files: Files, ranges: FileCitation[]) {
  const { entries, truncated } = await files.tree("");
  const candidates = entries
    .filter((entry) => regular(entry) && SETUP_FILES.test(entry.path))
    .sort((a, b) => Number(/^README/i.test(a.path)) - Number(/^README/i.test(b.path)));
  // Keep lockfiles visible even when a large listing must be clipped.
  const markers = entries.filter((entry) => regular(entry) && LOCKFILES.test(entry.path));
  const names = [...new Set([...markers, ...candidates, ...entries])]
    .map((e) => files.at(e.path) + (regular(e) ? "" : "/"))
    .join("\n");
  let text =
    "Root entries\n" + names.slice(0, 1800) + (truncated || names.length > 1800 ? partial : "");
  for (const entry of candidates.slice(0, 4)) {
    try {
      const rows = await files.lines(entry);
      if (rows?.length)
        text += "\n" + files.excerpt(ranges, entry.path, rows, 1, rows.length, 1800);
    } catch {
      files.signal.throwIfAborted();
      text += "\n" + files.at(entry.path) + " unavailable.";
    }
  }
  return text;
}

/** The parts of the likely files that the message or the last answer is about. */
async function sourcePreview(
  files: Files,
  { targets, terms, matches, focus, suggested }: ReturnType<typeof previewPaths>,
  { prior, mentioned }: { prior: FileCitation[]; mentioned: string[] },
  ranges: FileCitation[],
  room: number,
) {
  const each = Math.min(5000, room);
  const snippets = await Promise.all(
    targets.map(async (path) => {
      try {
        const entry = await files.find(path);
        if (!entry || !regular(entry)) return;
        const rows = await files.lines(entry);
        if (!rows?.length) return;
        const selected = prior
          .filter((c) => c.path === path)
          .slice(0, 16)
          .map(
            (c) => [Math.max(1, c.startLine - 2), Math.min(rows.length, c.endLine + 2)] as const,
          );
        if (mentioned.includes(path)) {
          const hit = rows.findIndex((line) => terms.some((t) => line.toLowerCase().includes(t)));
          selected.push([Math.max(1, hit - 12), Math.min(rows.length, hit + 50)]);
        }
        if (focus && suggested.includes(path)) {
          if (matches.some((e) => e.path === path) && rows.length <= 150)
            selected.push([1, rows.length]);
          else {
            const hits = rows.flatMap((line, i) => {
              const lower = line.toLowerCase();
              if (!lower.includes(focus) || lower.trim().startsWith("import ")) return [];
              const score =
                Number(terms.some((term) => lower.includes(term))) +
                Number(lower.includes(focus + ".")) +
                Number(lower.includes("("));
              return [{ i, score }];
            });
            for (const { i } of hits.sort((a, b) => b.score - a.score)) {
              if (!selected.some(([start, end]) => start <= i + 1 && end >= i + 1))
                selected.push([Math.max(1, i - 10), i + 24]);
              if (selected.length >= 3) break;
            }
          }
        }
        const local: FileCitation[] = [];
        let text = "";
        for (const [start, end] of combineRanges(selected)) {
          if (text.length >= each - 600) break;
          text += files.excerpt(local, path, rows, start, end, each - text.length);
        }
        if (text) return { text, local };
      } catch {
        files.signal.throwIfAborted();
      }
      return undefined;
    }),
  );
  let text = "";
  for (const item of snippets) {
    if (item && text.length + item.text.length <= room) {
      text += item.text;
      ranges.push(...item.local);
    }
  }
  for (const folder of new Set(ranges.map((c) => parent(c.path)))) {
    if (folder && text.length < room) text += await files.instructions(folder, ranges, true);
  }
  return text || "No preview available.";
}

async function searchCode(
  files: Files,
  { path, query }: z.infer<(typeof readers)["search_code"]["schema"]>,
  /** Lowercase text of the files a draft changed. Their matches come first. */
  changed: ReadonlyMap<string, string>,
  ranges: FileCitation[],
  share: number,
) {
  const [most, room, among] = [40, 8400, 16].map((all) => Math.ceil(all / share)) as [
    number,
    number,
    number,
  ];
  const scope = dir(path === "/" ? path : path.replace(/\/$/, ""));
  const target = scope ? await files.find(scope) : undefined;
  const single = target && regular(target);
  const { entries, truncated } = single
    ? { entries: [target], truncated: false }
    : await files.discover(scope);
  const needle = query.toLowerCase();
  const rank = (e: Entry) =>
    Number(!!changed.get(e.path)?.includes(needle)) * 20 +
    priority(e.path) +
    Number(e.path.toLowerCase().includes(needle)) * 4 +
    Number(files.index.has(e));
  const candidates = entries.filter(regular).sort((a, b) => rank(b) - rank(a));
  let skipped = truncated || candidates.length > among;
  const output: string[] = [];
  /** The lines that match, by file. People are told where, and only the model what they say. */
  const found = new Map<string, number[]>();
  let length = 0;
  for (
    let i = 0;
    i < Math.min(among, candidates.length) && output.length < most && length < room;
    i += 4
  ) {
    const batch = await Promise.all(
      candidates.slice(i, Math.min(i + 4, among)).map(async (file) => {
        try {
          return await files.lines(file, !single);
        } catch (e) {
          files.signal.throwIfAborted();
          if (single || !(e instanceof RepositoryError) || e.code !== "size") throw e;
          return undefined;
        }
      }),
    );
    for (const [offset, rows] of batch.entries()) {
      if (!rows) {
        skipped = true;
        continue;
      }
      const { path } = candidates[i + offset]!;
      let last = -1;
      for (const [n, line] of rows.entries()) {
        if (!line.toLowerCase().includes(needle)) continue;
        found.set(path, [...(found.get(path) ?? []), n + 1]);
        for (let j = Math.max(last + 1, n - 1); j <= Math.min(n + 1, rows.length - 1); j++) {
          const row = rows[j]!;
          const start = Math.max(0, row.toLowerCase().indexOf(needle) - 90);
          const result = files.at(path) + ":" + (j + 1) + " " + row.slice(start, start + 300);
          if (output.length >= most || length + result.length > room) {
            length = room;
            skipped = true;
            break;
          }
          length += result.length + 1;
          output.push(result);
          last = j;
          ranges.push({ path, startLine: j + 1, endLine: j + 1, sha: files.sha });
        }
        if (output.length >= most || length >= room) {
          skipped = true;
          break;
        }
      }
    }
  }
  const none = "No matches in the files searched.";
  const places = [...found].map(([path, lines]) => files.at(path) + ":" + lines.join(", "));
  return {
    content:
      (output.join("\n") || none) +
      (skipped
        ? "\n[Partial results. Use a specific file path or read_file for exact lines.]"
        : ""),
    shown: places.join("\n") || none,
  };
}

export type Arguments<Name extends Reader> = z.infer<(typeof readers)[Name]["schema"]>;
const label = (action: string, path: string) => (safePath(path) ? action + " " + path : action);
/** How each reading tool is shown beside the work. */
export const readingLabels: Record<Reader, (path: string) => string> = {
  read_file: (path) => label("Read", path),
  list_files: (path) => label("List files", path),
  search_files: () => "Search filenames",
  search_code: () => "Search code",
  read_instructions: (path) => label("Inspect repository instructions", path),
};
/** What each reading tool returns. `share`: how many repositories one call covers. */
function readingTools(files: Files, changed: ReadonlyMap<string, string>) {
  const tools: {
    [Name in Reader]: (
      args: Arguments<Name>,
      ranges: FileCitation[],
      share: number,
    ) => Promise<Result>;
  } = {
    async read_file(args, ranges) {
      const path = validPath(args.path);
      const folder = parent(path);
      const entry = await files.find(path);
      if (!entry || !regular(entry)) throw new RepositoryError("missing");
      const rows = await files.lines(entry);
      if (!rows?.length) return "Empty file.";
      const guidance =
        folder && !path.endsWith("/AGENTS.md")
          ? await files.instructions(folder, ranges, true)
          : "";
      const [start, end] = [args.startLine ?? 1, args.endLine ?? rows.length];
      return files.excerpt(ranges, path, rows, start, end, 20000) + "\n" + guidance;
    },
    async list_files(args, _, share) {
      const folder = dir(args.path);
      const { entries, truncated } = await (args.recursive
        ? files.discover(folder)
        : files.tree(folder));
      const most = Math.ceil((args.recursive ? 400 : 100) / share);
      const room = Math.ceil((args.recursive ? 16000 : 9000) / share);
      const listed = args.recursive
        ? entries.filter(regular).sort((a, b) => priority(b.path) - priority(a.path))
        : entries;
      const shown = listed
        .slice(0, most)
        .map((e) => files.at(e.path) + (regular(e) ? "" : "/"))
        .join("\n");
      const content =
        (shown.slice(0, room) || "No readable entries.") +
        (truncated || listed.length > most || shown.length > room ? partial : "");
      return { content, shown: content };
    },
    async search_files(args, _, share) {
      const { entries, truncated } = await files.discover(dir(args.path));
      const [most, room] = [Math.ceil(40 / share), Math.ceil(9000 / share)];
      const matches = entries.filter(
        (e) => regular(e) && e.path.toLowerCase().includes(args.query.toLowerCase()),
      );
      const shown = matches
        .sort((a, b) => priority(b.path) - priority(a.path))
        .slice(0, most)
        .map((e) => files.at(e.path))
        .join("\n");
      const content =
        (shown.slice(0, room) || "No matching filenames.") +
        (truncated || matches.length > most || shown.length > room ? partial : "");
      return { content, shown: content };
    },
    search_code: (args, ranges, share) => searchCode(files, args, changed, ranges, share),
    read_instructions: ({ path }, ranges) => files.instructions(dir(path), ranges),
  };
  return tools;
}

/** Runs the steps of a turn in one repository, or in the folder that several of them share. */
export function tracker(
  { signal, onActivity }: Pick<ConversationOptions, "signal" | "onActivity">,
  budget: ReadBudget,
  evidence: FileCitation[],
  of: {
    metrics?: RepositoryMetrics | undefined;
    authorize: () => Promise<unknown>;
    /** A step like this one was reported before, so only its failure is news. */
    repeats: () => boolean;
    /** The name of a repository that the chat does not hold, which people see beside each step. */
    apart?: string;
    /** What the model reads before the result. */
    head?: () => string;
    tag?: (range: FileCitation) => void;
  },
) {
  const { metrics, apart } = of;
  let reportError: Error | undefined;
  async function report(activity: RepositoryToolActivity) {
    try {
      await onActivity?.(activity);
    } catch (error) {
      reportError = new Error("Could not record repository activity.");
      throw error;
    }
  }
  const track: Track = async (
    tool,
    summary,
    work,
    { detail, failure, background = false } = {},
  ) => {
    signal.throwIfAborted();
    if (metrics) metrics.toolCalls++;
    if (++budget.calls > readLimits.calls) {
      if (metrics) metrics.limited = true;
      return { content: readErrors.limit, isError: true };
    }
    const started = Date.now();
    const base = {
      tool,
      summary: apart ? apart + " · " + summary : summary,
      toolCallId: "read-" + budget.calls,
      ...(detail && { detail: safeDetail({ ...detail, repository: apart }) }),
    };
    const quiet = background || of.repeats();
    if (!quiet) await report({ ...base, phase: "started" });
    const ranges: FileCitation[] = [];
    let content: string;
    let output: string | undefined;
    let error: string | undefined;
    try {
      signal.throwIfAborted();
      const broad = tool === "search_code" || tool === "search_files" || tool === "list_files";
      if (broad && (++budget.discoveries > readLimits.discoveries || budget.discoveryLeft < 256))
        throw new RepositoryError("discovery");
      if (budget.remaining < 256) throw new RepositoryError("limit");
      await of.authorize();
      const result = await work(ranges);
      content = (of.head?.() ?? "") + (typeof result === "string" ? result : result.content);
      if (typeof result !== "string") output = excerptOf(result.shown);
      if (broad) {
        if (content.length > budget.discoveryLeft) throw new RepositoryError("discovery");
        budget.discoveryLeft -= content.length;
      }
      if (content.length > budget.remaining) throw new RepositoryError("limit");
      for (const range of ranges) of.tag?.(range);
      evidence.push(...ranges);
      budget.remaining -= content.length;
      if (metrics) metrics.resultBytes += Buffer.byteLength(content);
    } catch (cause) {
      signal.throwIfAborted();
      if (cause instanceof RepositoryError && cause.code === "disconnected")
        budget.disconnected = true;
      error =
        cause instanceof RepositoryError
          ? readErrors[cause.code]
          : (failure?.(cause) ?? readErrors.unavailable);
      if (metrics && (error === readErrors.limit || error === readErrors.discovery))
        metrics.limited = true;
      content = error;
    }
    signal.throwIfAborted();
    if (quiet) {
      if (!error) return { content, isError: false };
      await report({ ...base, phase: "started" });
    }
    await report({
      ...base,
      phase: "finished",
      durationMs: Math.max(0, Date.now() - started),
      isError: !!error,
      ...(error ? { error } : output && { output }),
    });
    return { content, isError: !!error };
  };
  return {
    track,
    checkReporting: () => {
      if (reportError) throw reportError;
    },
  };
}

/** A repository that something names: one of several in the chat, or one that the turn found. */
interface Source {
  name: string;
  /** Where the chat has it, beside its others. */
  folder?: string;
  /** How many repositories share what a turn is shown before it asks. */
  share?: number;
  discovery?: DiscoveryRepository;
}

/**
 * Opens one repository at one commit. It returns what the model is shown of it before it
 * asks, and the means to read more. Without `source` it is the only one the chat has.
 */
export async function openSource(
  input: ConversationOptions,
  firstRead: () => void,
  budget: ReadBudget,
  evidence: FileCitation[],
  source?: Source,
) {
  const { repository, signal, execution } = input;
  const metrics = repository?.metrics;
  let snapshot: RepositorySnapshot | undefined;
  let base: RepositorySnapshot | undefined;
  // A turn starts over after each command or edit it waited for. Its opening reads
  // run again to rebuild the context, but they were already reported.
  let opening = !source?.discovery;
  const repeated =
    opening && !!execution?.receipts.some((receipt) => receipt.turn === execution.turn);
  /** A path as the chat names it. */
  const at = (path: string) => inFolder(source?.folder, path);
  const apart = source && !source.folder ? source.name : undefined;
  const { track, checkReporting } = tracker(input, budget, evidence, {
    metrics,
    authorize: async () => {
      if (snapshot) await repository!.authorize();
    },
    repeats: () => opening && repeated,
    ...(apart !== undefined && {
      apart,
      head: () =>
        snapshot ? JSON.stringify({ repository: apart, sha: snapshot.revision.sha }) + "\n" : "",
    }),
    tag,
  });
  /** What a passage was read from. The only repository of a chat has no name in it. */
  function tag(range: FileCitation) {
    if (source) range.repository = source.name;
    if (source?.folder) range.folder = source.folder;
    if (source?.discovery) range.discovery = { ...source.discovery, sha: range.sha };
  }

  let failure: RepositoryError["code"] | undefined;
  const resolved =
    repository &&
    (await track(
      "resolve_revision",
      "Resolve repository revision",
      async () => {
        const opened = await repository.open({ deferred: true }).catch((error: unknown) => {
          failure = error instanceof RepositoryError ? error.code : "unavailable";
          throw error;
        });
        const revision = repositoryRevisionSchema.parse(opened.revision);
        if (sensitive.test(revision.ref)) throw new RepositoryError("blocked");
        base = opened;
        snapshot = input.drafts?.current ? overlay(opened, input.drafts.current) : opened;
        return JSON.stringify(revision);
      },
      { background: true },
    ));
  if (!repository || !snapshot) {
    opening = false;
    return { track, checkReporting, failure, context: resolved?.content };
  }
  const { revision } = snapshot;
  await input.onRevision?.(revision);

  const files = fileAccess({
    snapshot,
    repository,
    signal,
    firstRead,
    shown: (path) => evidence.some((c) => c.repository === source?.name && c.path === path),
    at,
  });
  const context: string[] = [];
  let paths: Entry[] = [];
  if (input.setupEnvironment) {
    // Read bounded evidence of every selected repository before the first model call.
    const preview = await track("read_file", "Inspect environment setup files", (ranges) =>
      setupPreview(files, ranges),
    );
    if (!apart) context.push("Repository " + (source?.name ?? input.setupEnvironment));
    context.push(preview.content);
  } else if (!apart) {
    const root = await track(
      "read_instructions",
      "Inspect AGENTS.md and repository layout",
      async (ranges) => {
        // GitLab paginates even small recursive listings. Defer those until search.
        if (revision.provider !== "gitlab") {
          const listing = await files.tree("", true).catch(() => undefined);
          paths = listing?.entries.filter(regular) ?? [];
        }
        return files.instructions("", ranges);
      },
      { background: true },
    );
    context.push(root.content);
  }

  const share = source?.share ?? 1;
  const { previous } = input;
  if (previous && !source && previous.revision.sha !== revision.sha) context.push(REVISION_CHANGED);
  const prior = apart
    ? []
    : (previous?.citations.filter(
        (c) =>
          c.sha === revision.sha &&
          !c.discovery &&
          (!c.repository || !source || c.repository === source.name) &&
          safePath(c.path),
      ) ?? []);
  const command = commandRequest(input.prompt);
  const named = !command && input.prompt !== FILES_ONLY;
  const likely = previewPaths(named ? input.prompt : "", paths, command ? [] : prior);
  // A changed test, lockfile or new path can rank behind eight unrelated
  // committed sources. Prefer direct literal matches in the bounded overlay.
  const changed = new Map(
    input.drafts?.current?.files
      .filter((f) => f.after !== null)
      .map((f) => [f.path, f.after!.toLowerCase()]),
  );
  const mentioned = [...(apart ? [] : changed)]
    .filter(([path, text]) =>
      likely.terms.some((t) => path.toLowerCase().includes(t) || text.includes(t)),
    )
    .map(([path]) => path);
  likely.targets = [...new Set([...mentioned.slice(0, 3), ...likely.targets])].slice(
    0,
    Math.max(2, Math.ceil(5 / share)),
  );
  if (!input.setupEnvironment && likely.targets.length) {
    const preview = await track(
      "read_file",
      "Inspect relevant source ranges",
      (ranges) =>
        sourcePreview(files, likely, { prior, mentioned }, ranges, Math.ceil(12500 / share)),
      { detail: { paths: likely.targets.map(at) } },
    );
    context.push(preview.content);
  }
  const { matches, neighbors, relevant } = likely;
  const hints = [...new Set([...matches, ...neighbors, ...relevant].map((e) => at(e.path)))]
    .slice(0, Math.ceil(32 / share))
    .join("\n");
  if (hints) {
    const layout =
      (source?.folder ? `Some source files of ${source.folder}\n` : "Some of its source files\n") +
      hints.slice(0, Math.ceil(1500 / share));
    context.push(layout);
    budget.remaining -= layout.length;
    if (metrics) metrics.resultBytes += Buffer.byteLength(layout);
  }
  opening = false;

  const reading = readingTools(files, changed);
  /** Reads a path of this repository. */
  function read<Name extends Reader>(name: Name, input: unknown) {
    const args = readers[name].schema.parse(input) as Arguments<Name>;
    const path = at(args.path);
    return track(name, readingLabels[name](path), (ranges) => reading[name](args, ranges, 1), {
      detail: detailOf({ ...args, path }),
    });
  }
  /** Its part in a call that covers all repositories of the chat. */
  async function part<Name extends Reader>(name: Name, args: Arguments<Name>, share: number) {
    const ranges: FileCitation[] = [];
    const result = await reading[name](args, ranges, share);
    ranges.forEach(tag);
    return { result, ranges };
  }

  return {
    track,
    checkReporting,
    failure,
    context: context.join("\n"),
    revision,
    base,
    read,
    part,
    knownPaths: paths.map((e) => at(e.path)),
  };
}
export type OpenSource = Awaited<ReturnType<typeof openSource>>;
