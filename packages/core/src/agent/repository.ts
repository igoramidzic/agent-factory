import { isUtf8 } from "node:buffer";
import { z } from "zod";
import type { FileCitation, RepositoryTool, RepositoryToolActivity } from "../api-contract";
import { commitShaSchema, repositoryRevisionSchema, repositoryRefSchema } from "../api-contract";
import {
  MAX_FILE_BYTES,
  MAX_TREE_ENTRIES,
  readErrors,
  RepositoryError,
  type RepositorySnapshot,
  type RepositoryTree,
} from "../ports/repository";
import type { AgentTool, ConversationOptions, ToolOutput } from "./loop";

const pathInput = z.string().max(480);
const directory = z.strictObject({
  path: pathInput.default("").describe("Relative directory. Use an empty string for root."),
});
const search = directory.extend({ query: z.string().trim().min(1).max(128) });
const range = z.strictObject({
  path: pathInput,
  startLine: z.number().int().positive().nullable().default(null),
  endLine: z.number().int().positive().nullable().default(null),
});
type Entry = RepositoryTree["entries"][number];
const regular = (entry: Entry) => entry.mode === "100644" || entry.mode === "100755";
const parent = (path: string) => path.split("/").slice(0, -1).join("/");
// Defense in depth for accidentally committed credentials. Service credentials
// stay inside provider adapters. Never attempt to summarize blocked files.
const sensitive =
  /(?:-----BEGIN [\w ]*PRIVATE KEY-----|gh[pousr]_[\w-]{12,}|github_pat_|glpat-[\w-]+|AKIA[A-Z0-9]{16}|\bsk-[\w-]{16,}|\baf_(?:mcp_)?[\w-]{40,}|\bBearer\s+[\w.+/=-]{10,}|(?:https?|postgres(?:ql)?):\/\/[^/\s]+:[^/\s]+@|(?:token|api[_-]?key|password|secret|authorization)["']?\s*[:=]\s*(?:["'][^"'\n]{4,}|[\w+/=-]{8,}(?=\s*(?:$|[,;#]))))/im;
const hidden =
  /^(?:\.git|\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|\.aws|\.pypirc|\.docker|\.kube|credentials(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|p12|pfx|jks))$/i;
function safePath(path: string) {
  const parts = path.split("/");
  return (
    path.length <= 480 &&
    parts.length <= 16 &&
    !sensitive.test(path) &&
    !/[\p{Cc}\p{Cf}\\:\x60]/u.test(path) &&
    parts.every((part) => part && part !== "." && part !== ".." && !hidden.test(part))
  );
}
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

/** One turn, one snapshot. Nothing from the provider is ever executable. */
export async function repositoryTools(input: ConversationOptions, firstRead: () => void) {
  const { repository, signal } = input;
  const tools: AgentTool[] = [];
  const evidence: FileCitation[] = [];
  let calls = 0;
  let reads = 0;
  let remaining = 64000;
  let snapshot: RepositorySnapshot | undefined;
  let reportError: Error | undefined;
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
    work: () => Promise<string>,
  ): Promise<ToolOutput> {
    signal.throwIfAborted();
    if (++calls > 26) return { content: readErrors.limit, isError: true };
    const started = Date.now();
    const base = { tool, summary, toolCallId: "read-" + calls };
    await report({ ...base, phase: "started" });
    const evidenceStart = evidence.length;
    let content: string;
    let error: string | undefined;
    try {
      signal.throwIfAborted();
      if (remaining < 14000) throw new RepositoryError("limit");
      if (snapshot) await repository!.authorize();
      content = await work();
      remaining -= content.length;
    } catch (cause) {
      signal.throwIfAborted();
      evidence.length = evidenceStart;
      error = cause instanceof RepositoryError ? readErrors[cause.code] : readErrors.unavailable;
      content = error;
    }
    signal.throwIfAborted();
    await report({
      ...base,
      phase: "finished",
      durationMs: Math.max(0, Date.now() - started),
      isError: !!error,
      ...(error && { error }),
    });
    return { content, isError: !!error };
  }
  const resolved =
    repository &&
    (await activity("resolve_revision", "Resolve repository revision", async () => {
      const opened = await repository.open();
      const revision = repositoryRevisionSchema.parse(opened.revision);
      if (sensitive.test(revision.ref)) throw new RepositoryError("blocked");
      snapshot = opened;
      return JSON.stringify(revision);
    }));
  const revision = snapshot?.revision;
  if (!revision) return { tools, evidence, context: resolved?.content, revision };
  await input.onRevision?.(revision);

  function budget() {
    signal.throwIfAborted();
    if (++reads > 100) throw new RepositoryError("limit");
  }
  async function tree(path: string, recursive = false) {
    budget();
    const result = await snapshot!.tree(path, recursive);
    firstRead();
    const entries = result.entries
      .slice(0, MAX_TREE_ENTRIES)
      .filter(
        (e) =>
          (regular(e) || e.mode === "040000") &&
          safePath(e.path) &&
          (recursive ? !path || e.path.startsWith(path + "/") : parent(e.path) === path) &&
          commitShaSchema.safeParse(e.id).success,
      );
    return { entries, truncated: result.truncated || entries.length < result.entries.length };
  }
  async function lines(entry: Entry) {
    if (!regular(entry)) throw new RepositoryError("blocked");
    if (entry.size !== undefined && entry.size > MAX_FILE_BYTES) throw new RepositoryError("size");
    budget();
    const text = decode(await snapshot!.blob(entry.id));
    const rows = text.split("\n");
    if (rows.at(-1) === "") rows.pop();
    return rows;
  }
  function excerpt(path: string, rows: string[], start: number, end: number, max: number) {
    if (end < start || start > rows.length) throw new RepositoryError("range");
    let text = path + "\n";
    let next = start;
    for (; next <= Math.min(rows.length, end, start + 199); next++) {
      const line = next + ": " + rows[next - 1] + "\n";
      if (text.length + line.length > max) break;
      text += line;
    }
    if (next === start) throw new RepositoryError("size");
    evidence.push({ path, startLine: start, endLine: next - 1, sha: revision!.sha });
    return text + (next <= Math.min(end, rows.length) ? partial : "");
  }
  async function instructions(path: string) {
    let text = "";
    for (let current = path; ; current = parent(current)) {
      const file = current ? current + "/AGENTS.md" : "AGENTS.md";
      const entry = (await tree(current)).entries.find((e) => e.path === file);
      if (entry && regular(entry)) {
        const rows = await lines(entry);
        if (rows.length)
          text = excerpt(file, rows, 1, rows.length, 4000 - text.length) + "\n" + text;
      }
      if (!current || text.length >= 3400) break;
    }
    return text || "No applicable AGENTS.md found in the inspected directories.";
  }
  const root = await activity("read_instructions", "Inspect AGENTS.md", () => instructions(""));
  function add<T>(
    name: RepositoryTool,
    description: string,
    schema: z.ZodType<T>,
    summary: (args: T) => string,
    run: (args: T) => Promise<string>,
  ) {
    const definition: AgentTool<T> = {
      name,
      description,
      schema,
      describe: summary,
      run: (args) => activity(name, summary(args), () => run(args)),
    };
    tools.push(definition);
  }
  const label =
    (action: string) =>
    ({ path }: { path: string }) =>
      safePath(path) ? action + " " + path : action;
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
    (args) => instructions(dir(args.path)),
  );
  add(
    "list_files",
    "List files and child directories, up to 100.",
    directory,
    label("List files"),
    async (args) => {
      const { entries, truncated } = await tree(dir(args.path));
      const shown = entries
        .slice(0, 100)
        .map((e) => e.path + (regular(e) ? "" : "/"))
        .join("\n");
      return (
        (shown.slice(0, 9000) || "No readable entries.") +
        (truncated || entries.length > 100 || shown.length > 9000 ? partial : "")
      );
    },
  );
  add(
    "read_file",
    "Read numbered lines with applicable guidance. Inclusive, one-based startLine and endLine. Null for default. Up to 200 lines.",
    range,
    label("Read"),
    async (args) => {
      const path = validPath(args.path);
      const folder = parent(path);
      const entry = (await tree(folder)).entries.find((e) => e.path === path);
      if (!entry) throw new RepositoryError("missing");
      const rows = await lines(entry);
      if (!rows.length) return "Empty file.";
      const guidance = folder && !path.endsWith("/AGENTS.md") ? await instructions(folder) : "";
      return (
        excerpt(path, rows, args.startLine ?? 1, args.endLine ?? rows.length, 9000) +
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
      const { entries, truncated } = await tree(dir(args.path), true);
      const matches = entries.filter(
        (e) => regular(e) && e.path.toLowerCase().includes(args.query.toLowerCase()),
      );
      const shown = matches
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
    "Find literal text, case-insensitive. Searches up to 24 likely files and returns up to 20 matching lines. Narrow path for better coverage.",
    search,
    () => "Search code",
    async (args) => {
      const { entries, truncated } = await tree(dir(args.path), true);
      const query = args.query.toLowerCase();
      const rank = (e: Entry) =>
        Number(e.path.toLowerCase().includes(query)) * 4 +
        Number(/\.(?:[cm]?[jt]sx?|py|go|java|kt|cs|rs|rb|php|cpp|c|swift)$/i.test(e.path)) * 2 +
        Number(!/(?:test|spec|fixture|vendor|lock)/i.test(e.path));
      const files = entries.filter(regular).sort((a, b) => rank(b) - rank(a));
      const matches: string[] = [];
      let length = 0;
      let skipped = truncated || files.length > 24;
      for (let i = 0; i < Math.min(files.length, 24) && matches.length < 20; i += 4) {
        const batch = await Promise.all(
          files.slice(i, i + 4).map(async (file) => {
            try {
              return { file, rows: await lines(file) };
            } catch (error) {
              signal.throwIfAborted();
              if (error instanceof RepositoryError && error.code === "size") {
                skipped = true;
                return null;
              }
              throw error;
            }
          }),
        );
        for (const item of batch) {
          if (!item) continue;
          const path = item.file.path;
          for (const [index, line] of item.rows.entries()) {
            if (matches.length >= 20 || length >= 8500) {
              skipped = true;
              break;
            }
            const at = line.toLowerCase().indexOf(query);
            if (at === -1) continue;
            matches.push(
              path + ":" + (index + 1) + " " + line.slice(Math.max(0, at - 100), at + 200),
            );
            length += matches.at(-1)!.length;
            evidence.push({ path, startLine: index + 1, endLine: index + 1, sha: revision.sha });
          }
        }
      }
      return (
        (matches.join("\n") || "No matches in the files searched.") +
        (skipped || matches.length === 20 ? partial : "")
      );
    },
  );
  return {
    tools,
    revision,
    evidence,
    context: root.content,
    exhausted: () => calls >= 26 || reads >= 100 || remaining < 14000,
    checkReporting() {
      if (reportError) throw reportError;
    },
  };
}

/** Only attest to ranges that were actually returned in this attempt. */
export function citedAnswer(text: string, evidence: FileCitation[]) {
  const citations: FileCitation[] = [];
  for (const match of text.matchAll(/:(\d{1,7})(?:-(\d{1,7}))?(?![\w-])/gu)) {
    const startLine = Number(match[1]);
    const endLine = Number(match[2] ?? match[1]);
    const source = evidence.find((c) => {
      const offset = match.index - c.path.length;
      return (
        offset >= 0 &&
        (offset === 0 || /[\s(\x60\x5b]/u.test(text[offset - 1]!)) &&
        text.startsWith(c.path, offset) &&
        c.startLine <= startLine &&
        startLine <= endLine &&
        endLine <= c.endLine
      );
    });
    if (
      source &&
      !citations.some(
        (c) => c.path === source.path && c.startLine === startLine && c.endLine === endLine,
      )
    )
      citations.push({ ...source, startLine, endLine });
    if (citations.length === 20) break;
  }
  if (!citations.length) {
    for (const c of evidence) {
      if (!c.path.endsWith("AGENTS.md") && !citations.some((other) => other.path === c.path))
        citations.push(c);
      if (citations.length === 3) break;
    }
    if (citations.length)
      text +=
        "\n\nFiles inspected\n" +
        citations
          .map((c) => "- \x60" + c.path + ":" + c.startLine + "-" + c.endLine + "\x60")
          .join("\n");
  }
  return { text, citations };
}
