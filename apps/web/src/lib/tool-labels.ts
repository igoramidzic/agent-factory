/** How the agent's work reads in one line. The rows under it keep the raw call and its output. */
import type { RepositoryTool } from "@af/core/api-contract";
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

function kindOf({ name, summary }: ToolItem): string {
  if (name === "bash" || name === "shell" || name === "run_command") return commandKind(summary);
  return (KINDS as Record<string, Kind | undefined>)[name] ?? name;
}

/** While it does it, once it is done, and when it could not, where that is told. */
type Words = readonly [active: string, done: string, failed?: string | false];
type Told = Words | ((summary: string, count: number) => Words);

/** "a file", or how many. */
const many = (count: number, one: string, more: string) => (count === 1 ? one : `${count} ${more}`);

const file = (active: string, done: string) => (summary: string, count: number) => {
  // "Read src/fee.ts", after its repository where a chat has several. Older calls only name the file.
  const path = summary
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
  search: ["Searching code", "Searched code"],
  test: ["Running tests", "Ran tests"],
  diff: ["Checking changes", "Checked changes"],
  command(_, count) {
    const what = many(count, "a command", "commands");
    return ["Running " + what, "Ran " + what];
  },
  list(_, count) {
    const what = many(count, "a directory", "directories");
    return ["Listing " + what, "Listed " + what];
  },
  read_diff: ["Reading the changes", "Read the changes"],
  resolve_revision: ["Checking revision", "Checked revision"],
  search_repositories: ["Looking for repositories", "Looked for repositories"],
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
  jira_read: ["Reading Jira", "Read Jira", "Couldn’t read Jira"],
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
  const count = calls.length;
  if (kind === "web_fetch" && !active && count > 1) {
    const read = calls.filter((page) => page.result && !page.result.failed).length;
    if (read < count) return `Read ${read} of ${count} web pages`;
  }
  // It failed only if no try worked.
  const call = calls.find(({ result }) => !result?.failed) ?? calls[0]!;
  const words = (TOLD as Record<string, Told | undefined>)[kind];
  if (!words) {
    const times = count > 1 ? ` × ${count}` : "";
    return `${active ? "Using" : "Used"} ${kind.replaceAll("_", " ")}${times}`;
  }
  const [doing, done, failed] = typeof words === "function" ? words(call.summary, count) : words;
  return active ? doing : (call.result?.failed && failed) || done;
}

const lowerFirst = (text: string) => text[0]!.toLowerCase() + text.slice(1);

/** One line for a run of tool calls. */
export function toolLabel(tools: ToolItem[], active: boolean): string {
  const kinds = new Map<string, ToolItem[]>();
  for (const tool of tools) {
    const kind = kindOf(tool);
    // What one call carries out differs from the next.
    const key = kind === "carry_out" ? `${kind} ${tool.summary}` : kind;
    kinds.set(key, [...(kinds.get(key) ?? []), tool]);
  }
  if (kinds.size > 2 && !active) return `Used ${tools.length} tools`;
  const [first, second] = [...kinds.values()].slice(0, 2).map((calls) => told(calls, active));
  if (!second) return first ?? "";
  const more = kinds.size > 2 ? ` +${kinds.size - 2} more` : "";
  return `${first} and ${lowerFirst(second)}${more}`;
}

/** One line for a finished run of tool calls, edits and commands. */
export function workLabel(tools: ToolItem[], commands: CommandItem[]): string {
  const edited = new Set(commands.flatMap(({ edits }) => edits?.map(({ path }) => path) ?? []));
  const ran = commands.filter(({ edits }) => !edits).length;
  const [first = "", ...rest] = [
    tools.length && toolLabel(tools, false),
    edited.size && "Edited " + many(edited.size, [...edited][0]!.split("/").at(-1)!, "files"),
    ran && "Ran " + many(ran, "a command", "commands"),
  ].filter((part) => typeof part === "string");
  return [first, ...rest.map(lowerFirst)].join(", ").replace(/, ([^,]*)$/, " and $1");
}
