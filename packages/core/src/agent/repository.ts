import { safePath, sensitive } from "../file-safety";
export { safePath, sensitive } from "../file-safety";
import { overlay, type DraftContent } from "../pipeline/drafts";
import { isUtf8 } from "node:buffer";
import { z } from "zod";
import type {
  DiscoveryRepository,
  FileCitation,
  RepositoryTool,
  RepositoryToolActivity,
} from "../api-contract";
import { repositoryRevisionSchema, repositoryRefSchema } from "../api-contract";
import {
  MAX_FILE_BYTES,
  readErrors,
  readLimits,
  RepositoryError,
  type RepositorySnapshot,
  type RepositoryAccess,
  type RepositoryDiscovery,
} from "../ports/repository";
import type { AgentTool, ConversationOptions, ToolOutput } from "./loop";

import { repositoryIndex, parent, priority, regular, type Entry } from "./repository-index";

const pathInput = z.string().max(480);
const directory = z.strictObject({
  path: pathInput.default("").describe("Relative directory. Use an empty string for root."),
});
const listing = directory.extend({
  recursive: z.boolean().default(false).describe("Every file below the directory"),
});
const search = directory.extend({ query: z.string().trim().min(1).max(128) });
const range = z.strictObject({
  path: pathInput,
  startLine: z.number().int().positive().nullable().default(null),
  endLine: z.number().int().positive().nullable().default(null),
});
const validPath = (path: string) => {
  if (!safePath(path)) throw new RepositoryError("blocked");
  return path;
};
const dir = (path: string) => (path === "" || path === "." ? "" : validPath(path));
const partial = "\n[Partial results. Narrow the directory or line range.]";

function decode(bytes: Uint8Array) {
  if (bytes.length > MAX_FILE_BYTES || bytes.includes(0) || !isUtf8(bytes))
    throw new RepositoryError("size");
  const text = Buffer.from(bytes)
    .toString()
    .replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" || c === "\t" ? c : ""));
  if (sensitive.test(text)) throw new RepositoryError("size");
  return text;
}

function snapshotIndex(
  snapshot: RepositorySnapshot,
  access: RepositoryAccess,
  signal: AbortSignal,
  draft?: DraftContent,
) {
  return repositoryIndex(
    draft ? overlay(snapshot, draft) : snapshot,
    access,
    signal,
    () => {},
    safePath,
    decode,
  );
}

/** Composer suggestions share the agent's bounded, filtered tree. Never fetch file contents. */
export async function listRepositoryFiles(
  access: RepositoryAccess,
  signal: AbortSignal,
  draft?: DraftContent,
) {
  const snapshot = await access.open();
  const index = snapshotIndex(snapshot, access, signal, draft);
  const { entries, truncated } = await index.tree("", true);
  await access.authorize();
  return {
    paths: entries
      .filter(
        (entry) => regular(entry) && (entry.size === undefined || entry.size <= MAX_FILE_BYTES),
      )
      .map((entry) => entry.path),
    truncated,
  };
}

/** Apply the same path, regular file, size and content checks as read_file. */
export async function readCitedFile(
  access: RepositoryAccess,
  citation: FileCitation,
  signal: AbortSignal,
  draft?: DraftContent,
) {
  const snapshot = await access.open();
  if (snapshot.revision.sha !== citation.sha || draft?.id !== citation.draftRevision)
    throw new RepositoryError("unavailable");
  const index = snapshotIndex(snapshot, access, signal, draft);
  const entry = await index.find(validPath(citation.path));
  if (!entry) throw new RepositoryError("missing");
  const lines = await index.lines(entry);
  if (!lines || lines.length < citation.endLine) throw new RepositoryError("range");
  await access.authorize();
  return { lines };
}

interface ReadBudget {
  calls: number;
  remaining: number;
  discoveries: number;
  discoveryLeft: number;
}
interface Source {
  discovery?: DiscoveryRepository;
  name: string;
  prefix: string;
}

/** Resolve each authorized source once. Keep provider caches and draft overlays
 * separate, while charging discovery and evidence to the same turn budget. */
export async function repositoryTools(input: ConversationOptions, firstRead: () => void) {
  const contexts = input.contextRepositories ?? [];
  if (
    contexts.length > 4 ||
    (contexts.length && !input.repository) ||
    new Set(contexts.map((c) => c.name)).size !== contexts.length ||
    contexts.some(
      ({ name }) =>
        !name ||
        name.length > 256 ||
        name.trim() !== name ||
        name.includes("//") ||
        /[\p{Cc}\p{Cf}\x60:]/u.test(name) ||
        sensitive.test(name),
    )
  ) {
    throw new RepositoryError("unavailable");
  }
  const budget = {
    calls: 0,
    discoveries: 0,
    discoveryLeft: readLimits.discovery,
    remaining: readLimits.output,
  };
  const evidence: FileCitation[] = [];
  const primary = await sourceTools(input, firstRead, budget, evidence);
  const sources = [primary];
  const labels: string[] = [];
  const repositories = input.repository ? [input.repository] : [];
  for (const [i, { name, repository, writable, draft }] of contexts.entries()) {
    if (!primary.revision) throw new RepositoryError("unavailable");
    const prefix = "context_" + (i + 1) + "_";
    const source = await sourceTools(
      {
        ...input,
        repository,
        previous: undefined,
        // Read with what the chat saved there. Only the working repository can change.
        drafts: draft && {
          current: draft,
          editable: false,
          recovery: false,
          diff: () => Promise.resolve([]),
        },
        attachment: undefined,
        onRevision: undefined,
      },
      firstRead,
      budget,
      evidence,
      { name, prefix },
    );
    if (!source.revision) throw new RepositoryError("unavailable");
    labels.push(
      JSON.stringify({
        repository: name,
        tools: prefix + "*",
        citation: name + "//path:line",
        revision: source.revision,
        ...(input.working && { access: writable ? "writable" : "read-only" }),
        ...(draft && { draft: draft.files.map((file) => file.path) }),
        ...(input.setupEnvironment && { setup: source.context }),
      }),
    );
    sources.push(source);
    repositories.push(repository);
  }
  const discovery =
    input.discovery &&
    !input.setupEnvironment &&
    input.reviewEvidence === undefined &&
    !input.publicationRevision &&
    (!input.repository || primary.revision)
      ? discoveryTools(input.discovery, input, primary.activity, async (name, entry, access) => {
          const source = await sourceTools(
            {
              ...input,
              repository: access,
              onRevision: undefined,
              previous: undefined,
              drafts: undefined,
              attachment: undefined,
            },
            firstRead,
            budget,
            evidence,
            { name, prefix: "", discovery: entry },
          );
          if (source.revision) {
            sources.push(source);
            repositories.push(access);
          }
          return source;
        })
      : undefined;
  return {
    ...primary,
    discovery,
    repositories,
    tools: [...sources.flatMap((s) => s.tools), ...(discovery?.tools ?? [])],
    context: labels.length
      ? primary.context +
        (input.working ? "\nOther repositories\n" : "\nRead-only repositories\n") +
        labels.join("\n")
      : primary.context,
    exhausted: () =>
      budget.calls >= readLimits.calls ||
      budget.remaining < 256 ||
      repositories.reduce((sum, repo) => sum + (repo.metrics?.providerMs.length ?? 0), 0) >=
        readLimits.requests,
    checkReporting() {
      for (const source of sources) source.checkReporting?.();
    },
    async checkAccess() {
      if (!contexts.length && !input.setupEnvironment && !discovery?.used) return;
      input.signal.throwIfAborted();
      try {
        await Promise.all(repositories.map((r) => r.authorize()));
      } catch {
        input.signal.throwIfAborted();
        throw new RepositoryError("unavailable");
      }
    },
  };
}

async function sourceTools(
  input: ConversationOptions,
  firstRead: () => void,
  budget: ReadBudget,
  evidence: FileCitation[],
  source?: Source,
) {
  const { repository, signal } = input;
  const metrics = repository?.metrics;

  const tools: AgentTool[] = [];
  let snapshot: RepositorySnapshot | undefined;
  let base: RepositorySnapshot | undefined;
  let reportError: Error | undefined;
  // A turn starts over after each command or edit it waited for. Its opening reads
  // run again to rebuild the context, but they were already reported.
  const { execution } = input;
  let opening = !source?.discovery;
  const repeated =
    opening && !!execution?.receipts.some((receipt) => receipt.turn === execution.turn);
  async function report(activity: RepositoryToolActivity) {
    try {
      await input.onActivity?.(activity);
    } catch (error) {
      reportError = new Error("Could not record repository activity.");
      throw error;
    }
  }
  async function activity(
    tool: RepositoryTool,
    summary: string,
    work: (ranges: FileCitation[]) => Promise<string>,
    failure?: (error: unknown) => string,
    background = false,
  ): Promise<ToolOutput> {
    signal.throwIfAborted();
    if (metrics) metrics.toolCalls++;
    if (++budget.calls > readLimits.calls) {
      if (metrics) metrics.limited = true;
      return { content: readErrors.limit, isError: true };
    }
    const started = Date.now();
    const base = {
      tool,
      summary: source ? source.name + " · " + summary : summary,
      toolCallId: "read-" + budget.calls,
    };
    // Background steps are the service's own setup. Show one only when it fails.
    const quiet = background || (opening && repeated);
    if (!quiet) await report({ ...base, phase: "started" });
    const ranges: FileCitation[] = [];
    let content: string;
    let error: string | undefined;
    try {
      signal.throwIfAborted();
      const broad = tool === "search_code" || tool === "search_files" || tool === "list_files";
      if (broad && (++budget.discoveries > readLimits.discoveries || budget.discoveryLeft < 256))
        throw new RepositoryError("discovery");
      if (budget.remaining < 256) throw new RepositoryError("limit");
      if (snapshot) await repository!.authorize();
      content = await work(ranges);
      if (source && snapshot) {
        content =
          JSON.stringify({ repository: source.name, sha: snapshot.revision.sha }) + "\n" + content;
      }
      if (broad) {
        if (content.length > budget.discoveryLeft) throw new RepositoryError("discovery");
        budget.discoveryLeft -= content.length;
      }
      if (content.length > budget.remaining) throw new RepositoryError("limit");
      for (const range of ranges) {
        if (source) range.repository = source.name;
        if (source?.discovery) range.discovery = { ...source.discovery, sha: range.sha };
        evidence.push(range);
      }
      budget.remaining -= content.length;
      if (metrics) metrics.resultBytes += Buffer.byteLength(content);
    } catch (cause) {
      signal.throwIfAborted();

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
      ...(error && { error }),
    });
    return { content, isError: !!error };
  }
  function checkReporting() {
    if (reportError) throw reportError;
  }
  let failure: RepositoryError["code"] | undefined;
  const resolved =
    repository &&
    (await activity(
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
      undefined,
      true,
    ));
  const revision = snapshot?.revision;
  if (!revision) {
    opening = false;
    return {
      tools,
      evidence,
      activity,
      checkReporting,
      context: resolved?.content,
      revision,
      failure,
    };
  }
  await input.onRevision?.(revision);

  const index = repositoryIndex(snapshot!, repository!, signal, firstRead, safePath, decode);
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
    let text = path + "\n";
    let next = start;
    for (; next <= Math.min(rows.length, end, start + 399); next++) {
      const line = next + ": " + rows[next - 1] + "\n";
      if (text.length + line.length > max) break;
      text += line;
    }
    if (next === start) throw new RepositoryError("size");
    ranges.push({ path, startLine: start, endLine: next - 1, sha: revision!.sha });
    return text + (next <= Math.min(end, rows.length) ? partial : "");
  }
  async function instructions(path: string, ranges: FileCitation[], automatic = false) {
    let text = "";
    for (let current = path; ; current = parent(current)) {
      const file = current ? current + "/AGENTS.md" : "AGENTS.md";
      if (
        !automatic ||
        (!evidence.some((c) => c.repository === source?.name && c.path === file) &&
          !ranges.some((c) => c.path === file))
      ) {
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
  let paths: Entry[] = [];
  const root =
    !input.setupEnvironment &&
    !source &&
    (await activity(
      "read_instructions",
      "Inspect AGENTS.md and repository layout",
      async (ranges) => {
        // GitLab paginates even small recursive listings. Defer those until search.
        if (revision.provider !== "gitlab") {
          const listing = await tree("", true).catch(() => undefined);
          paths = listing?.entries.filter(regular) ?? [];
        }
        return instructions("", ranges);
      },
      undefined,
      true,
    ));
  const context = root ? [root.content] : [];
  if (input.setupEnvironment) {
    // Read bounded evidence for *every* selected repository before the first
    // model call. Lockfiles can be enormous; list names and read manifests.
    const preview = await activity(
      "read_file",
      "Inspect environment setup files",
      async (ranges) => {
        const { entries, truncated } = await tree("");
        const candidates = entries
          .filter(regular)
          .filter((entry) =>
            /^(?:package\.json|pyproject\.toml|requirements(?:-dev)?\.txt|setup\.py|Pipfile|global\.json|Directory\.Packages\.props|.+\.(?:[cf]sproj|vbproj)|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(?:\.kts)?|\.agent-factory\.yml|\.nvmrc|\.node-version|\.python-version|README\.md)$/i.test(
              entry.path,
            ),
          )
          .sort((a, b) => Number(/^README/i.test(a.path)) - Number(/^README/i.test(b.path)));
        // Keep lockfiles visible even when a large listing must be clipped.
        const markers = entries.filter(
          (e) =>
            regular(e) &&
            /^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|packages\.lock\.json|.+\.(?:slnx?|lockb?))$/i.test(
              e.path,
            ),
        );
        const names = [...new Set([...markers, ...candidates, ...entries])]
          .map((e) => e.path + (regular(e) ? "" : "/"))
          .join("\n");
        let text =
          "Root entries\n" +
          names.slice(0, 1800) +
          (truncated || names.length > 1800 ? partial : "");
        for (const entry of candidates.slice(0, 4)) {
          try {
            const rows = await lines(entry);
            if (rows?.length)
              text += "\n" + excerpt(ranges, entry.path, rows, 1, rows.length, 1800);
          } catch {
            signal.throwIfAborted();
            text += "\n" + entry.path + " unavailable.";
          }
        }
        return text;
      },
    );
    if (!source) context.push("Primary repository " + input.setupEnvironment);
    context.push(preview.content);
  }
  if (input.attachment?.kind === "source") {
    const { path, startLine, endLine: last } = input.attachment;
    const selected = await activity("read_file", "Read attached lines", async (ranges) => {
      const entry = await find(validPath(path));
      if (!entry || !regular(entry)) throw new RepositoryError("missing");
      const rows = await lines(entry);
      if (!rows?.length || startLine > rows.length) throw new RepositoryError("range");
      const endLine = last ?? Math.min(rows.length, startLine + 199);
      if (endLine > rows.length) throw new RepositoryError("range");
      const text = excerpt(ranges, path, rows, startLine, endLine, 9000);
      if (ranges[0]?.endLine !== endLine) throw new RepositoryError("size");
      return text + "\n" + (await instructions(parent(path), ranges, true));
    });
    if (selected.isError) throw new RepositoryError("unavailable");
    context.push("Attached source at " + revision.sha + "\n" + selected.content);
  }
  const previous = input.previous;
  const current =
    previous?.revision.sha === revision.sha && previous.revision.provider === revision.provider;
  if (previous && !current)
    context.push(
      "Revision changed. Previous answers are historical only. Verify current claims afresh.",
    );
  const prior = current
    ? previous.citations.filter((c) => !c.repository && c.sha === revision.sha && safePath(c.path))
    : [];
  const command = commandRequest(input.prompt);
  const { matches, neighbors, relevant, focus, suggested, targets, terms } = previewPaths(
    command ? "" : input.prompt,
    paths,
    command ? [] : prior,
  );
  // A changed test, lockfile or new path can rank behind eight unrelated
  // committed sources. Prefer direct literal matches in the bounded overlay.
  const changed = new Map(
    input.drafts?.current?.files
      .filter((f) => f.after !== null)
      .map((f) => [f.path, f.after!.toLowerCase()]),
  );
  const mentioned = [...(source ? [] : changed)]
    .filter(([path, text]) => terms.some((t) => path.toLowerCase().includes(t) || text.includes(t)))
    .map(([path]) => path);
  targets.splice(
    0,
    targets.length,
    ...[...new Set([...mentioned.slice(0, 3), ...targets])].slice(0, 5),
  );
  if (!input.setupEnvironment && targets.length) {
    const preview = await activity(
      "read_file",
      "Inspect relevant source ranges",
      async (ranges) => {
        const snippets = await Promise.all(
          targets.map(async (path) => {
            try {
              const entry = await find(path);
              if (!entry || !regular(entry)) return;
              const rows = await lines(entry);
              if (!rows?.length) return;
              const selected = prior
                .filter((c) => c.path === path)
                .slice(0, 16)
                .map(
                  (c) =>
                    [Math.max(1, c.startLine - 2), Math.min(rows.length, c.endLine + 2)] as const,
                );
              if (mentioned.includes(path)) {
                const hit = rows.findIndex((line) =>
                  terms.some((t) => line.toLowerCase().includes(t)),
                );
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
                if (text.length >= 4400) break;
                text += excerpt(local, path, rows, start, end, 5000 - text.length);
              }
              if (text) return { text, local };
            } catch {
              signal.throwIfAborted();
            }
            return undefined;
          }),
        );
        let text = "";
        for (const item of snippets) {
          if (item && text.length + item.text.length <= 12500) {
            text += item.text;
            ranges.push(...item.local);
          }
        }
        for (const dir of new Set(ranges.map((c) => parent(c.path)))) {
          if (dir && text.length < 12500) text += await instructions(dir, ranges, true);
        }
        return text || "No preview available.";
      },
    );
    context.push(preview.content);
  }
  const hints = [...new Set([...matches, ...neighbors, ...relevant].map((e) => e.path))]
    .slice(0, 32)
    .join("\n");
  if (hints) {
    const layout = "Partial source paths\n" + hints.slice(0, 1500);
    context.push(layout);
    budget.remaining -= layout.length;
    if (metrics) metrics.resultBytes += Buffer.byteLength(layout);
  }
  opening = false;
  function add<T>(
    name: RepositoryTool,
    description: string,
    schema: z.ZodType<T>,
    summary: (args: T) => string,
    run: (args: T, ranges: FileCitation[]) => Promise<string>,
  ) {
    // Secondary handles never offer other refs, draft access or mutations.
    if (source && (name === "resolve_revision" || name === "read_diff")) return;
    const definition: AgentTool<T> = {
      name: source ? source.prefix + name : name,
      description: source ? "Reads another repository. " + description : description,
      schema,
      describe: summary,
      run: (args) => activity(name, summary(args), (ranges) => run(args, ranges)),
    };
    tools.push(definition);
  }
  const label =
    (action: string) =>
    ({ path }: { path: string }) =>
      safePath(path) ? action + " " + path : action;
  if (input.drafts?.current) {
    const { diff } = input.drafts;
    add(
      "read_diff",
      "Inspect unpublished changes. Use turn null for accumulated, 0 for latest, or the number of an edit turn. Optional path and character offset for paging.",
      z.strictObject({
        turn: z.number().int().nonnegative().nullable(),
        path: pathInput.nullable(),
        offset: z.number().int().nonnegative(),
      }),
      () => "Read draft changes",
      async ({ turn, path, offset }) => {
        const files = await diff(turn);
        const text = files
          .filter((f) => !path || path === f.path)
          .map((f) =>
            [
              f.status,
              f.oldPath,
              f.path,
              "\n",
              f.diff ?? "[Large diff omitted. Read the proposed file.]",
            ].join(" "),
          )
          .join("\n");
        return (
          (text.slice(offset, offset + 10000) || "No changes here.") +
          (text.length > offset + 10000 ? "\n[More available]" : "")
        );
      },
    );
  }
  add(
    "resolve_revision",
    "Resolve a branch or full commit ID to metadata. Null returns this turn's pinned revision. Looking up another ref never changes the files or citations.",
    z.strictObject({ ref: repositoryRefSchema.nullable().default(null) }),
    () => "Check repository revision",
    async ({ ref }) => {
      if (!ref || ref === revision.ref || ref === revision.sha) return JSON.stringify(revision);
      if (sensitive.test(ref)) throw new RepositoryError("blocked");
      const lookup = repositoryRevisionSchema.parse(await repository!.resolve(ref));
      return JSON.stringify({ lookup, pinned: revision });
    },
  );
  add(
    "read_instructions",
    "Inspect AGENTS.md in a directory and its ancestors.",
    directory,
    label("Inspect repository instructions"),
    (args, ranges) => instructions(dir(args.path), ranges),
  );
  add(
    "list_files",
    "List files and child directories, up to 100. Set recursive to list every file below the directory in one call, up to 400, source first: prefer that to walking directories one at a time.",
    listing,
    label("List files"),
    async (args) => {
      const folder = dir(args.path);
      const { entries, truncated } = await (args.recursive ? discover(folder) : tree(folder));
      const [most, room] = args.recursive ? [400, 16000] : [100, 9000];
      const listed = args.recursive
        ? entries.filter(regular).sort((a, b) => priority(b.path) - priority(a.path))
        : entries;
      const shown = listed
        .slice(0, most)
        .map((e) => e.path + (regular(e) ? "" : "/"))
        .join("\n");
      return (
        (shown.slice(0, room) || "No readable entries.") +
        (truncated || listed.length > most || shown.length > room ? partial : "")
      );
    },
  );
  add(
    "read_file",
    "Read numbered lines with applicable guidance. Inclusive, one-based startLine and endLine. Null for default. Up to 400 lines. Read a whole file in one call rather than in pieces.",
    range,
    label("Read"),
    async (args, ranges) => {
      const path = validPath(args.path);
      const folder = parent(path);
      const entry = await find(path);
      if (!entry || !regular(entry)) throw new RepositoryError("missing");
      const rows = await lines(entry);
      if (!rows?.length) return "Empty file.";
      const guidance =
        folder && !path.endsWith("/AGENTS.md") ? await instructions(folder, ranges, true) : "";
      return (
        excerpt(ranges, path, rows, args.startLine ?? 1, args.endLine ?? rows.length, 20000) +
        "\n" +
        guidance
      );
    },
  );
  add(
    "search_files",
    "Find files by case-insensitive path substring, recursively. Up to 40 results.",
    search,
    () => "Search filenames",
    async (args) => {
      const { entries, truncated } = await discover(dir(args.path));
      const matches = entries.filter(
        (e) => regular(e) && e.path.toLowerCase().includes(args.query.toLowerCase()),
      );
      const shown = matches
        .sort((a, b) => priority(b.path) - priority(a.path))
        .slice(0, 40)
        .map((e) => e.path)
        .join("\n");
      return (
        (shown.slice(0, 9000) || "No matching filenames.") +
        (truncated || matches.length > 40 || shown.length > 9000 ? partial : "")
      );
    },
  );
  add(
    "search_code",
    "Literal text in one file or up to 16 likely files under a directory. Use a file path for reliable coverage. Up to 40 lines including context.",
    search.extend({ path: pathInput.default("").describe("File or directory, empty for root") }),
    () => "Search code",
    async ({ path, query }, ranges) => {
      const scope = dir(path === "/" ? path : path.replace(/\/$/, ""));
      const target = scope ? await find(scope) : undefined;
      const single = target && regular(target);
      const { entries, truncated } = single
        ? { entries: [target], truncated: false }
        : await discover(scope);
      const needle = query.toLowerCase();
      const matchesDraft = new Set(
        [...changed].filter(([, text]) => text.includes(needle)).map(([path]) => path),
      );
      const rank = (e: Entry) =>
        Number(matchesDraft.has(e.path)) * 20 +
        priority(e.path) +
        Number(e.path.toLowerCase().includes(needle)) * 4 +
        Number(index.has(e));
      const files = entries.filter(regular).sort((a, b) => rank(b) - rank(a));
      let skipped = truncated || files.length > 16;
      const output: string[] = [];
      let length = 0;
      for (
        let i = 0;
        i < Math.min(16, files.length) && output.length < 40 && length < 8400;
        i += 4
      ) {
        const batch = await Promise.all(
          files.slice(i, i + 4).map(async (file) => {
            try {
              return await lines(file, !single);
            } catch (e) {
              signal.throwIfAborted();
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
          const path = files[i + offset]!.path;
          let last = -1;
          for (const [n, line] of rows.entries()) {
            if (!line.toLowerCase().includes(needle)) continue;
            for (let j = Math.max(last + 1, n - 1); j <= Math.min(n + 1, rows.length - 1); j++) {
              const row = rows[j]!;
              const start = Math.max(0, row.toLowerCase().indexOf(needle) - 90);
              const result = path + ":" + (j + 1) + " " + row.slice(start, start + 300);
              if (output.length >= 40 || length + result.length > 8400) {
                length = 8400;
                skipped = true;
                break;
              }
              length += result.length + 1;
              output.push(result);
              last = j;
              ranges.push({ path, startLine: j + 1, endLine: j + 1, sha: revision.sha });
            }
            if (output.length >= 40 || length >= 8400) {
              skipped = true;
              break;
            }
          }
        }
      }
      return (
        (output.join("\n") || "No matches in the files searched.") +
        (skipped
          ? "\n[Partial results. Use a specific file path or read_file for exact lines.]"
          : "")
      );
    },
  );
  return {
    tools,
    activity,
    revision,
    evidence,
    base,
    knownPaths: paths.map((e) => e.path),
    context: context.join("\n"),
    checkReporting,
  };
}

type OpenSource = Awaited<ReturnType<typeof sourceTools>>;

/** A directory hit is a turn-local read handle. Only an explicit client
 * action can turn a suggestion into a pinned working repository. */
function discoveryTools(
  directoryPort: RepositoryDiscovery,
  input: ConversationOptions,
  activity: OpenSource["activity"],
  open: (name: string, entry: DiscoveryRepository, access: RepositoryAccess) => Promise<OpenSource>,
) {
  // Never reopen a pinned repository at its default branch or bypass its draft.
  const pinned = new Set(input.contextRepositories?.map((source) => source.name));
  if (input.primaryRepositoryName) pinned.add(input.primaryRepositoryName);
  const known = new Map<string, DiscoveryRepository>();
  const opened = new Map<string, Promise<OpenSource>>();
  const repository = z
    .string()
    .min(1)
    .max(520)
    .describe("Exact repository key from search_repositories in this turn.");
  let searches = 0;
  let proposed: DiscoveryRepository | undefined;
  const proposals = new Set<string>();
  let asked = false;
  const tools: AgentTool[] = [
    {
      name: "search_repositories",
      description:
        "Find accessible repositories by name or description. Empty query lists candidates. Start with offset 0, use nextOffset to page. Results are metadata only.",
      schema: z.strictObject({
        query: z.string().trim().max(128),
        offset: z.int().min(0).max(200).default(0),
      }),
      describe: () => "Find repositories",
      run: ({ query, offset }: { query: string; offset: number }) =>
        activity("search_repositories", "Find repositories", async () => {
          if (++searches > 6) throw new RepositoryError("limit");
          if (sensitive.test(query) || /[\p{Cc}\p{Cf}]/u.test(query))
            throw new RepositoryError("blocked");
          const page = await directoryPort.search(query, offset);
          const repositories = [];
          for (const entry of page.repositories) {
            const { ref, provider, slug, readOnly, description } = entry;
            const name = ref ? ref.tla + "/" + ref.repo : provider + "/" + slug;
            if (
              pinned.has(name) ||
              name.length > 520 ||
              /[\p{Cc}\p{Cf}\x60:]/u.test(name) ||
              name.includes("//") ||
              sensitive.test(name) ||
              sensitive.test(slug)
            )
              continue;
            const existing = known.get(name);
            if (existing && (existing.provider !== provider || existing.slug !== slug))
              throw new RepositoryError("unavailable");
            known.set(name, { ref, provider, slug, readOnly });
            repositories.push({
              repository: name,
              provider,
              slug: provider === "git" ? undefined : slug,
              readOnly: !!readOnly,
              description:
                description && !sensitive.test(description) ? description.slice(0, 160) : undefined,
            });
          }
          return JSON.stringify({
            repositories,
            warning: page.warning,
            more: page.more,
            nextOffset: page.more && offset < 200 ? offset + 20 : undefined,
          });
        }),
    },
  ];
  function resolve(name: string) {
    const entry = known.get(name);
    if (!entry) return;
    const pending = opened.get(name);
    if (pending) return pending;
    if (opened.size >= 5) return;
    const access = directoryPort.access(entry);
    const source = open(name, entry, access);
    opened.set(name, source);
    return source;
  }
  for (const [name, schema, description] of [
    ["read_file", range, "Read up to 400 numbered lines. Use null for default bounds."],
    ["list_files", directory, "List files and child directories."],
    ["search_files", search, "Find files by path substring."],
    [
      "search_code",
      search,
      "Search literal text in a file or up to sixteen likely files under a directory. Coverage can be partial.",
    ],
    ["read_instructions", directory, "Read applicable AGENTS.md files."],
  ] as const) {
    tools.push({
      name: input.repository ? "other_" + name : name,
      description,
      schema: schema.extend({ repository }),
      describe: () => description,
      async run({ repository, ...args }: { repository: string }) {
        const source = await resolve(repository);
        const tool = source?.tools.find((t) => t.name === name);
        if (!tool)
          return {
            isError: true,
            content:
              "Unavailable repository. Use an exact result from search_repositories. Inspect at most five repositories per turn.",
          };
        return tool.run(tool.schema.parse(args));
      },
    });
  }
  const proposeSummary = input.selectTarget
    ? "Choose working repository"
    : "Suggest working repository";
  if (!input.repository && input.canSelectTarget)
    tools.push(
      {
        name: "propose_repository",
        description:
          (input.selectTarget
            ? "Start the requested change in one writable repository."
            : "Offer the owner one writable repository for a requested change. Does not attach, edit or run anything.") +
          " Ask for clarification if ambiguous.",
        schema: z.strictObject({ repository }),
        describe: () => proposeSummary,
        run: ({ repository }: { repository: string }) =>
          activity("propose_repository", proposeSummary, async () => {
            const entry = known.get(repository);
            proposals.add(repository);
            if (!entry || entry.readOnly || proposals.size > 1 || proposed)
              throw new RepositoryError("unavailable");
            const source = await resolve(repository);
            if (!source?.revision) throw new RepositoryError("unavailable");
            proposed = { ...entry, sha: source.revision.sha };
            return "The user can confirm this repository to continue their request in this chat. No changes yet.";
          }),
      },
      {
        name: "ask_for_repository",
        description:
          "Show the user a repository picker under your reply. Only for a requested change or test run that needs a repository when none was named or the target stays unclear. Then ask which one in your reply.",
        schema: z.strictObject({}),
        describe: () => "Ask for a repository",
        run() {
          asked = true;
          return Promise.resolve({ content: "The picker appears under your reply." });
        },
      },
    );
  return {
    tools,
    get used() {
      return searches > 0;
    },
    get workIn() {
      return proposals.size === 1 ? proposed : undefined;
    },
    /** The request needs a working repository, whether or not one could be proposed. */
    get needsTarget() {
      return asked || proposals.size > 0;
    },
  };
}

// Coalesce nearby follow-up context before rendering numbered lines.
function combineRanges(selected: (readonly [number, number])[]) {
  const merged: [number, number][] = [];
  for (const [start, end] of selected.sort(([a], [b]) => a - b)) {
    const last = merged.at(-1);
    if (last && last[1] + 1 >= start) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** "Run git status" names a command, not source to read. "Run the auth tests and fix them" may need both. */
function commandRequest(prompt: string) {
  return (
    /^\s*(?:please\s+)?(?:re-?)?run\s+(?!(?:the|an?|all|any|every|some|my|our|your|its?|this|that|these|those)\b)[^\n]{1,200}\s*$/i.test(
      prompt,
    ) && !/\b(?:and|then)\b/i.test(prompt)
  );
}

// A matching source basename and nearby entry points can often answer the
// opening question without first asking the model how to navigate the tree.
function previewPaths(prompt: string, paths: Entry[], prior: FileCitation[]) {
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
export { citedAnswer } from "./citations";
