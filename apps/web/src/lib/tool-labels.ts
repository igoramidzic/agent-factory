/** How the agent's work reads: a run of it in one line, and each step in a row under that. */
import type { RepositoryTool, ToolDetail } from "@af/core/api-contract";
import type { CommandItem, ToolItem } from "@/lib/timeline";

/** Several tools do each of these, and they are told as one. */
type Kind = "read" | "edit" | "write" | "search" | "list" | "test" | "diff" | "command";

/** The tools of today's chats, and those that agents before them had. */
const KINDS = {
  read_file: "read",
  read_document: "read",
  read_instructions: "read",
  read: "read",
  view_file: "read",
  edit_document: "edit",
  edit: "edit",
  edit_file: "edit",
  replace_file_content: "edit",
  multi_replace_file_content: "edit",
  write_document: "write",
  write_file: "write",
  write_to_file: "write",
  search_code: "search",
  search_files: "search",
  grep_search: "search",
  find_by_name: "search",
  list_files: "list",
  list_dir: "list",
} satisfies Record<string, Kind>;

/** What a command is for, where it is one that everybody runs. */
function commandKind(command: string): Kind {
  if (/^(rg|grep|git grep|find)\s/.test(command)) return "search";
  if (
    /^((npm|pnpm|yarn|bun) (run )?test|pytest|python3? -m pytest|go test|cargo test)\b/.test(
      command,
    )
  )
    return "test";
  return /^git diff\b/.test(command) ? "diff" : "command";
}

/** The shells of older agents. Today's commands are items of their own. */
const isShell = (name: string) => name === "bash" || name === "shell" || name === "run_command";

function kindOf({ name, summary }: ToolItem): string {
  if (isShell(name)) return commandKind(summary);
  return (KINDS as Record<string, Kind | undefined>)[name] ?? name;
}

/** While it does it, once it is done, and when it could not, where that is told. */
type Words = readonly [active: string, done: string, failed?: string | false];
type Told = Words | ((summary: string, count: number, detail: ToolDetail) => Words);

/** "a file", or how many. */
const many = (count: number, one: string, more: string) => (count === 1 ? one : `${count} ${more}`);

const file =
  (active: string, done: string) => (summary: string, count: number, given: ToolDetail) => {
    // Older calls only have "Read src/fee.ts", after the repository where a chat has several.
    const path = (given.path ?? summary)
      .replace("Inspect relevant source ranges", "related files")
      .replace(/^(?:.* · )?(?:Read|Inspect)(?: |$)/, "")
      .replace(/ \+\d+ −\d+$/, "");
    const name = path.startsWith("{") ? "" : path.split("/").at(-1);
    const what = many(count, name || "a file", "files");
    return [`${active} ${what}`, `${done} ${what}`] as const;
  };

const CARRIED_OUT: Record<string, Words> = {
  jira: ["Changing Jira", "Changed Jira", "Couldn’t change Jira"],
  skill: ["Saving the skill", "Saved the skill", "Couldn’t save the skill"],
};

const LOOKUP_VERBS: Record<string, Words> = {
  Read: ["Reading", "Read"],
  List: ["Listing", "Listed"],
  Search: ["Searching", "Searched"],
  Find: ["Looking for", "Looked for"],
};

/** The summary is what it does there, such as "Read Jira issue APP-1". */
const lookup =
  (place: string): Told =>
  (summary, count) => {
    const [, verb, what] = /^(Read|List|Search|Find) (.+)$/.exec(summary) ?? [];
    const [doing, done] = LOOKUP_VERBS[verb ?? ""] ?? [];
    const failed = "Couldn’t read " + place;
    return doing && count === 1
      ? [`${doing} ${what}`, `${done} ${what}`, failed]
      : ["Reading " + place, "Read " + place, failed];
  };

/** What a push does on the code host. */
const PUSHED: Record<string, Words> = {
  push: ["Pushing the branch", "Pushed the branch", "Couldn’t push the branch"],
  "pull-request": ["Creating the PR", "Created the PR", "Couldn’t create the PR"],
  "merge-request": ["Creating the MR", "Created the MR", "Couldn’t create the MR"],
};

/** From what a call says of itself, and how many there were. A new tool needs its words here. */
const TOLD: Record<Kind | Exclude<RepositoryTool, keyof typeof KINDS>, Told> = {
  read: file("Reading", "Read"),
  edit: file("Editing", "Edited"),
  write: file("Writing", "Wrote"),
  search: (_, count, { query }) =>
    count === 1 && query
      ? [`Searching for “${query}”`, `Searched for “${query}”`]
      : ["Searching code", "Searched code" + (count > 1 ? ` ${count} times` : "")],
  test: ["Running tests", "Ran tests"],
  diff: ["Checking changes", "Checked changes"],
  command(_, count) {
    const what = many(count, "a command", "commands");
    return ["Running " + what, "Ran " + what];
  },
  list(_, count, { path }) {
    const what = many(count, path ?? "a directory", "directories");
    return ["Listing " + what, "Listed " + what];
  },
  read_diff: ["Reading the changes", "Read the changes"],
  resolve_revision: ["Checking revision", "Checked revision"],
  search_repositories: ["Looking for repositories", "Looked for repositories"],
  search_codebase_index: (_, count) => [
    "Searching the codebase index",
    "Searched the codebase index" + (count > 1 ? ` ${count} times` : ""),
  ],
  describe_repository(_, count, { query }) {
    const what = many(count, query?.split("/").at(-1) || "a repository", "repositories");
    return ["Looking up " + what, "Looked up " + what];
  },
  find_dependents(_, count, { query }) {
    const what = many(count, query?.split("/").at(-1) || "a repository", "repositories");
    return ["Checking what uses " + what, "Checked what uses " + what];
  },
  find_references(_, count, { query }) {
    const what = many(count, query ?? "a name", "names");
    return ["Looking for references to " + what, "Looked for references to " + what];
  },
  propose_repository: ["Suggesting a repository", "Suggested a repository"],
  // The summary is the repository, by workspace and name.
  work_in_repository(summary, count) {
    const name = summary.split("/").slice(1).join("/") || "another repository";
    const where = many(count, name, "repositories");
    return ["Moving to " + where, "Moved to " + where, count === 1 && "Couldn’t move to " + where];
  },
  web_fetch: (_, count) => [
    "Reading the web",
    "Read " + many(count, "a web page", "web pages"),
    "Couldn’t read the page",
  ],
  ask_codebase_analyst: (_, count) => [
    "Asking Codebase Analyst",
    "Asked Codebase Analyst",
    count === 1 && "Couldn’t ask Codebase Analyst",
  ],
  gitlab_read: lookup("GitLab"),
  jira_read: lookup("Jira"),
  jira_propose: ["Drafting a Jira change", "Drafted a Jira change", "Couldn’t draft a Jira change"],
  // The summary is the request, such as "pull request #42".
  open_request: (summary) => [
    "Checking " + summary,
    "Checked " + summary,
    "Couldn’t check " + summary,
  ],
  propose_reply: ["Drafting a reply", "Drafted a reply", "Couldn’t draft a reply"],
  propose_skill: ["Drafting a skill", "Drafted a skill", "Couldn’t draft a skill"],
  read_skill: (_, count) => [
    "Reading a skill",
    "Read " + many(count, "a skill", "skills"),
    "Couldn’t read a skill",
  ],
  use_skill: ["Using a skill", "Used a skill"],
  update_memory: ["Updating memory", "Updated memory"],
  present_plan: ["Writing the plan", "Wrote the plan", "Couldn’t finish the plan"],
  // The summary says which kind of proposal it was: mostly a reply.
  carry_out(summary, count) {
    const what = many(count, "the reply", "replies");
    return CARRIED_OUT[summary] ?? ["Sending " + what, "Sent " + what, "Couldn’t send " + what];
  },
  offer_publication: (summary) =>
    PUSHED[summary] ?? ["Pushing the commit", "Pushed the commit", "Couldn’t push the commit"],
  spawn_agent(_, count) {
    const what = many(count, "a sub-agent", "sub-agents");
    return ["Starting " + what, "Started " + what];
  },
  // The service's own line for it is "Message" and the sub-agent's name.
  message_agent(summary, count) {
    const whom = many(count, summary.replace(/^Message /, "") || "a sub-agent", "sub-agents");
    return ["Messaging " + whom, "Messaged " + whom, count === 1 && "Couldn’t message " + whom];
  },
  message_parent: [
    "Messaging the main chat",
    "Messaged the main chat",
    "Couldn’t message the main chat",
  ],
};

/** One line for calls of one kind. */
function told(calls: ToolItem[], active: boolean): string {
  const kind = kindOf(calls[0]!);
  const count = calls.reduce((sum, { detail }) => sum + (detail?.paths?.length ?? 1), 0);
  if (kind === "web_fetch" && !active && count > 1) {
    const read = calls.filter((page) => page.result && !page.result.failed).length;
    if (read < count) return `Read ${read} of ${count} web pages`;
  }
  // It failed only if no try worked.
  const call = calls.find(({ result }) => !result?.failed) ?? calls[0]!;
  const words = (TOLD as Record<string, Told | undefined>)[kind];
  // Guidance is asked for by the directory it is about.
  const given =
    call.name === "read_instructions" && call.detail
      ? { path: "AGENTS.md" }
      : { path: call.detail?.paths?.[0], ...call.detail };
  if (!words) {
    const times = count > 1 ? ` × ${count}` : "";
    return `${active ? "Using" : "Used"} ${kind.replaceAll("_", " ")}${times}`;
  }
  const [doing, done, failed] =
    typeof words === "function" ? words(call.summary, count, given) : words;
  return active ? doing : (call.result?.failed && failed) || done;
}

const lowerFirst = (text: string) => text[0]!.toLowerCase() + text.slice(1);

/** More kinds of work than this do not fit on a line. */
const KINDS_SHOWN = 4;

/** Each kind of work in a run, in the order it began. */
function parts(tools: ToolItem[], active: boolean): string[] {
  const kinds = new Map<string, ToolItem[]>();
  for (const tool of tools) {
    const kind = kindOf(tool);
    // What one call carries out differs from the next.
    const key = kind === "carry_out" ? `${kind} ${tool.summary}` : kind;
    kinds.set(key, [...(kinds.get(key) ?? []), tool]);
  }
  return [...kinds.values()].map((calls) => told(calls, active));
}

/** "Read a.ts, searched code and ran a command" */
function sentence(all: string[]): string {
  const [first = "", ...rest] = all.slice(0, KINDS_SHOWN);
  const shown = [first, ...rest.map(lowerFirst)];
  const more = all.length > KINDS_SHOWN ? ` +${all.length - KINDS_SHOWN} more` : "";
  return [shown.slice(0, -1).join(", "), ...shown.slice(-1)].filter(Boolean).join(" and ") + more;
}

/** One line for a run of tool calls. */
export const toolLabel = (tools: ToolItem[], active: boolean) => sentence(parts(tools, active));

/** One step in a row: what was done, to what, and where. */
export interface StepLabel {
  said: string;
  /** What it was about, which stands out in the row. */
  subject?: string | undefined;
  rest?: string | undefined;
}

/** The lines the service gives its own calls, after the repository where a chat has several. */
const SERVICE_LINE =
  /^(?:(.+?) · )?(?:Read|List files|Search code|Search filenames|Find repositories)(?: (.+))?$/;

/** What a call was given. Older calls only say so in their summary, and not what they looked for. */
export function detailOf(tool: ToolItem): ToolDetail {
  const { detail, summary } = tool;
  if (detail) return detail;
  const [line, repository, path] = SERVICE_LINE.exec(summary) ?? [];
  if (line) return { ...(repository && { repository }), ...(path && { path }) };
  // The service's own reads say what they are for, and some agents only gave their raw input.
  if (!summary || /^(?:\{|Inspect )/.test(summary) || isShell(tool.name)) return {};
  const kind = kindOf(tool);
  if (kind === "search") return { query: summary };
  return ["read", "edit", "write", "list"].includes(kind) ? { path: summary } : {};
}

function linesOf({ startLine, endLine }: ToolDetail) {
  if (!startLine && !endLine) return undefined;
  if (!endLine) return `from line ${startLine}`;
  return startLine === endLine ? `line ${endLine}` : `lines ${startLine ?? 1}–${endLine}`;
}

/** The row of one step under the line that sums up its run. */
export function stepLabel(tool: ToolItem, active: boolean): StepLabel {
  const { name, summary } = tool;
  const say = (doing: string, done: string) => (active ? doing : done);
  if (isShell(name)) return { said: say("Running", "Ran"), subject: summary };
  const detail = detailOf(tool);
  const { path, query } = detail;
  const kind = kindOf(tool);
  if (name === "read_instructions" && tool.detail)
    return { said: say("Reading", "Read"), subject: "AGENTS.md", rest: path && "for " + path };
  if (kind === "read" && detail.paths)
    return { said: say("Reading", "Read"), subject: detail.paths.join(", ") };
  if (kind === "read" && path)
    return { said: say("Reading", "Read"), subject: path, rest: linesOf(detail) };
  if (kind === "edit" && path) return { said: say("Editing", "Edited"), subject: path };
  if (kind === "write" && path) return { said: say("Writing", "Wrote"), subject: path };
  if (kind === "list" && (path || tool.detail))
    return { said: say("Listing", "Listed"), subject: path ?? "the root directory" };
  if (kind === "search" && query) {
    const what = name === "search_files" ? " file names for" : " code for";
    return {
      said: say("Searching", "Searched") + what,
      subject: query,
      rest: path && "in " + path,
    };
  }
  if (kind === "search_repositories" && query)
    return { said: say("Looking for", "Looked for") + " repositories matching", subject: query };
  if (kind === "search_codebase_index" && query)
    return { said: say("Searching", "Searched") + " the codebase index for", subject: query };
  if (kind === "describe_repository" && query)
    return { said: say("Looking up", "Looked up"), subject: query };
  if (kind === "find_dependents" && query)
    return { said: say("Checking", "Checked") + " what uses", subject: query };
  if (kind === "find_references" && query)
    return { said: say("Looking for", "Looked for") + " references to", subject: query };
  const said = toolLabel([tool], active);
  if (name === "web_fetch") return { said, subject: /^Fetch ([^\s/?#@]+)$/.exec(summary)?.[1] };
  // A tool without words of its own here has only its summary to go by.
  const known = name === "propose_skill" || name === "read_skill" || !(kind in TOLD);
  return { said, subject: (known && !summary.startsWith("{") && summary) || undefined };
}

/** Whether a run reads more than one repository, so that its rows have to say which. */
export function readsSeveral(tools: ToolItem[]): boolean {
  const reads = tools.filter((tool) => ["read", "search", "list"].includes(kindOf(tool)));
  return new Set(reads.map((tool) => detailOf(tool).repository)).size > 1;
}

/** One line for a finished run of tool calls, edits and commands. */
export function workLabel(tools: ToolItem[], commands: CommandItem[]): string {
  const edited = new Set(commands.flatMap(({ edits }) => edits?.map(({ path }) => path) ?? []));
  const ran = commands.filter(({ edits }) => !edits).length;
  return sentence(
    [
      ...parts(tools, false),
      edited.size && "Edited " + many(edited.size, [...edited][0]!.split("/").at(-1)!, "files"),
      ran && "Ran " + many(ran, "a command", "commands"),
    ].filter((part) => typeof part === "string"),
  );
}
