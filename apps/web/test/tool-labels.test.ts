import { expect, it } from "vitest";
import type { CommandItem, ToolItem } from "../src/lib/timeline";
import { readsSeveral, stepLabel, toolLabel, workLabel } from "../src/lib/tool-labels";

const call = (name: string, summary: string, failed?: boolean): ToolItem => ({
  kind: "tool",
  seq: 1,
  at: "",
  role: "author",
  name,
  summary,
  result: failed === undefined ? undefined : { failed, output: undefined },
});

it.each([
  // What the call says of itself, then: at it, done, failed, and two of them.
  ["read_file", "src/fee.ts", "Reading fee.ts", "Read fee.ts", "Read fee.ts", "Read 2 files"],
  ["edit_document", "plan.md +3 −1", "Editing plan.md", "Edited plan.md", "", "Edited 2 files"],
  ["write_document", "plan.md", "Writing plan.md", "Wrote plan.md", "", "Wrote 2 files"],
  [
    "present_plan",
    "",
    "Writing the plan",
    "Wrote the plan",
    "Couldn’t finish the plan",
    "Wrote the plan",
  ],
  ["read_file", "Read src/fee.ts", "Reading fee.ts", "Read fee.ts", "", "Read 2 files"],
  ["read_file", "Read README.md", "Reading README.md", "Read README.md", "", "Read 2 files"],
  ["read_file", "DEV/api · Read go.mod", "Reading go.mod", "Read go.mod", "", "Read 2 files"],
  // A path that must not be shown is left out.
  ["read_file", "Read", "Reading a file", "Read a file", "", "Read 2 files"],
  [
    "read_file",
    "Inspect relevant source ranges",
    "Reading related files",
    "Read related files",
    "",
    "Read 2 files",
  ],
  ["read", '{"path":"a.ts"}', "Reading a file", "Read a file", "", "Read 2 files"],
  ["list_files", "", "Listing a directory", "Listed a directory", "", "Listed 2 directories"],
  ["read_diff", "", "Reading the changes", "Read the changes", "", "Read the changes"],
  [
    "work_in_repository",
    "github/team/api",
    "Moving to team/api",
    "Moved to team/api",
    "Couldn’t move to team/api",
    "Moved to 2 repositories",
  ],
  [
    "web_fetch",
    "Fetch example.com",
    "Reading the web",
    "Read a web page",
    "Couldn’t read the page",
    "Read 2 web pages",
  ],
  [
    "gitlab_read",
    "List merge requests in pay/ledger",
    "Listing merge requests in pay/ledger",
    "Listed merge requests in pay/ledger",
    "Couldn’t read GitLab",
    "Read GitLab",
  ],
  [
    "open_request",
    "pull request #42",
    "Checking pull request #42",
    "Checked pull request #42",
    "Couldn’t check pull request #42",
    "Checked pull request #42",
  ],
  [
    "search_codebase_index",
    "Search the codebase index",
    "Searching the codebase index",
    "Searched the codebase index",
    "",
    "Searched the codebase index 2 times",
  ],
  [
    "describe_repository",
    "Look up a repository",
    "Looking up a repository",
    "Looked up a repository",
    "",
    "Looked up 2 repositories",
  ],
  [
    "find_dependents",
    "Find what uses a repository",
    "Checking what uses a repository",
    "Checked what uses a repository",
    "",
    "Checked what uses 2 repositories",
  ],
  [
    "find_references",
    "Find references",
    "Looking for references to a name",
    "Looked for references to a name",
    "",
    "Looked for references to 2 names",
  ],
  // Drafted, never sent.
  [
    "propose_reply",
    "Draft a reply",
    "Drafting a reply",
    "Drafted a reply",
    "Couldn’t draft a reply",
    "Drafted a reply",
  ],
  ["carry_out", "jira", "Changing Jira", "Changed Jira", "Couldn’t change Jira", "Changed Jira"],
  [
    "carry_out",
    "?",
    "Sending the reply",
    "Sent the reply",
    "Couldn’t send the reply",
    "Sent 2 replies",
  ],
  ["read_skill", "x", "Reading a skill", "Read a skill", "Couldn’t read a skill", "Read 2 skills"],
  ["spawn_agent", "", "Starting a sub-agent", "Started a sub-agent", "", "Started 2 sub-agents"],
  [
    "message_agent",
    "Message Session map",
    "Messaging Session map",
    "Messaged Session map",
    "Couldn’t message Session map",
    "Messaged 2 sub-agents",
  ],
  // A tool of an older agent, or of a newer service.
  ["some_tool", "", "Using some tool", "Used some tool", "", "Used some tool × 2"],
])("says what %s does", (name, summary, active, done, failed, two) => {
  expect(toolLabel([call(name, summary)], true)).toBe(active);
  const over = call(name, summary, false);
  expect(toolLabel([over], false)).toBe(done);
  expect(toolLabel([over, over], false)).toBe(two);
  // Agents try again all the time, so only what a person asked for is said to have failed.
  expect(toolLabel([call(name, summary, true)], false)).toBe(failed || done);
  expect(toolLabel([call(name, summary, true), over], false)).toBe(
    name === "web_fetch" ? "Read 1 of 2 web pages" : two,
  );
});

it("goes by what a call was given rather than by its line", () => {
  const read = (name: string, summary: string, path: string) =>
    toolLabel([{ ...call(name, summary, false), detail: { path } }], false);
  expect(read("read_file", "Read", "src/fee.ts")).toBe("Read fee.ts");
  expect(read("read_instructions", "Inspect repository instructions src", "src")).toBe(
    "Read AGENTS.md",
  );
  const preview = { ...call("read_file", "Inspect", false), detail: { paths: ["a.ts", "b.ts"] } };
  expect(toolLabel([preview], false)).toBe("Read 2 files");
  expect(read("list_files", "List files src/fees", "src/fees")).toBe("Listed src/fees");
  const asked = (name: string, query: string) =>
    toolLabel([{ ...call(name, "", false), detail: { query } }], false);
  expect(asked("describe_repository", "gitlab/pay/limits")).toBe("Looked up limits");
  expect(asked("find_dependents", "gitlab/pay/limits")).toBe("Checked what uses limits");
  expect(asked("find_references", "/limits/check")).toBe("Looked for references to /limits/check");
});

it("says what a shell command is for, where it is one that everybody runs", () => {
  const label = (command: string) => toolLabel([call("bash", command)], true);
  expect(label("rg fee src")).toBe("Searching code");
  expect(label("pnpm run test")).toBe("Running tests");
  expect(label("git diff --stat")).toBe("Checking changes");
  expect(label("git commit -m x")).toBe("Running a command");
});

it("tells each kind of work in a run, and how many more there were than fit", () => {
  const run = [
    call("read_file", "a.ts", false),
    call("search_code", "", false),
    // Another way to search is not another thing.
    call("search_files", "", false),
  ];
  expect(toolLabel(run, false)).toBe("Read a.ts and searched code 2 times");
  const more = [...run, call("jira_read", "", false), call("web_fetch", "", false)];
  expect(toolLabel(more, true)).toBe(
    "Reading a.ts, searching code, reading Jira and reading the web",
  );
  expect(toolLabel(more, false)).toBe(
    "Read a.ts, searched code 2 times, read Jira and read a web page",
  );
  expect(toolLabel([...more, call("read_diff", "", false)], false)).toBe(
    "Read a.ts, searched code 2 times, read Jira and read a web page +1 more",
  );
});

it("tells apart what the agent carried out", () => {
  const [reply, jira, skill] = ["reply", "jira", "skill"].map((what) =>
    call("carry_out", what, false),
  ) as [ToolItem, ToolItem, ToolItem];
  expect(toolLabel([reply, reply], false)).toBe("Sent 2 replies");
  expect(toolLabel([reply, jira], false)).toBe("Sent the reply and changed Jira");
  expect(toolLabel([reply, jira, skill], false)).toBe(
    "Sent the reply, changed Jira and saved the skill",
  );
});

it.each<[name: string, summary: string, detail: ToolItem["detail"], done: string]>([
  ["search_code", "Search code", { query: "webhook" }, "Searched code for|webhook|"],
  [
    "search_code",
    "Search code",
    { query: "webhook", path: "convex/plaid" },
    "Searched code for|webhook|in convex/plaid",
  ],
  ["search_files", "Search filenames", { query: "sync" }, "Searched file names for|sync|"],
  ["read_file", "Read src/a.ts", { path: "src/a.ts" }, "Read|src/a.ts|"],
  [
    "read_file",
    "Read src/a.ts",
    { path: "src/a.ts", startLine: 40, endLine: 90 },
    "Read|src/a.ts|lines 40–90",
  ],
  ["read_file", "Read a.ts", { path: "a.ts", startLine: 40 }, "Read|a.ts|from line 40"],
  ["read_file", "Read a.ts", { path: "a.ts", startLine: 4, endLine: 4 }, "Read|a.ts|line 4"],
  ["read_instructions", "Inspect", { path: "src" }, "Read|AGENTS.md|for src"],
  ["list_files", "List files src", { path: "src" }, "Listed|src|"],
  ["list_files", "List files", {}, "Listed|the root directory|"],
  [
    "search_repositories",
    "Find repositories",
    { query: "billing" },
    "Looked for repositories matching|billing|",
  ],
  [
    "search_codebase_index",
    "Search the codebase index",
    { query: "payment limits" },
    "Searched the codebase index for|payment limits|",
  ],
  [
    "describe_repository",
    "Look up a repository",
    { query: "gitlab/pay/limits" },
    "Looked up|gitlab/pay/limits|",
  ],
  [
    "find_dependents",
    "Find what uses a repository",
    { query: "gitlab/pay/limits" },
    "Checked what uses|gitlab/pay/limits|",
  ],
  [
    "find_references",
    "Find references",
    { query: "/limits/check" },
    "Looked for references to|/limits/check|",
  ],
  // What must not be shown was left out by the service.
  ["search_code", "Search code", {}, "Searched code||"],
  // Older calls have only their line.
  ["search_code", "x/api · Search code", undefined, "Searched code||"],
  ["read_file", "x/api · Read src/a.ts", undefined, "Read|src/a.ts|"],
  ["read_file", "Inspect relevant source ranges", undefined, "Read related files||"],
  [
    "read_file",
    "Inspect relevant source ranges",
    { paths: ["src/a.ts", "b.css"] },
    "Read|src/a.ts, b.css|",
  ],
  ["grep_search", "webhook", undefined, "Searched code for|webhook|"],
  ["bash", "rg webhook", undefined, "Ran|rg webhook|"],
  ["some_tool", "with this", undefined, "Used some tool|with this|"],
  ["web_fetch", "Fetch example.com", undefined, "Read a web page|example.com|"],
  [
    "gitlab_read",
    "Read merge request pay/ledger!14",
    undefined,
    "Read merge request pay/ledger!14||",
  ],
  ["jira_read", "Read Jira issue APP-12", undefined, "Read Jira issue APP-12||"],
  ["jira_read", "Search Jira issues", undefined, "Searched Jira issues||"],
])("says what the step %s did: %s %j", (name, summary, detail, done) => {
  const { said, subject, rest } = stepLabel(
    { ...call(name, summary, false), ...(detail && { detail }) },
    false,
  );
  expect([said, subject, rest].map((part) => part ?? "").join("|")).toBe(done);
});

it("names repositories in the rows only where a run reads several", () => {
  const read = (repository?: string): ToolItem => ({
    ...call("read_file", "", false),
    detail: { path: "a.ts", ...(repository && { repository }) },
  });
  // Looking for one reads none.
  expect(readsSeveral([call("search_repositories", ""), read("x/api"), read("x/api")])).toBe(false);
  expect(readsSeveral([read(), read("x/api")])).toBe(true);
});

it("sums up a turn's calls, edits and commands", () => {
  const command = (...paths: string[]) =>
    ({ edits: paths.length ? paths.map((path) => ({ path })) : undefined }) as CommandItem;
  const read = call("read_file", "a.ts", false);
  expect(workLabel([], [])).toBe("");
  expect(workLabel([], [command()])).toBe("Ran a command");
  expect(workLabel([read], [command("src/b.ts")])).toBe("Read a.ts and edited b.ts");
  expect(
    workLabel([read], [command("src/b.ts"), command("src/b.ts", "c.ts"), command(), command()]),
  ).toBe("Read a.ts, edited 2 files and ran 2 commands");
});
