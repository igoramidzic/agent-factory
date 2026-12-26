import { expect, it } from "vitest";
import type { CommandItem, ToolItem } from "../src/lib/timeline";
import { toolLabel, workLabel } from "../src/lib/tool-labels";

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
  ["read_file", "Read src/fee.ts", "Reading fee.ts", "Read fee.ts", "", "Read 2 files"],
  ["read_file", "Read README.md", "Reading README.md", "Read README.md", "", "Read 2 files"],
  ["read_file", "DEV/api · Read go.mod", "Reading go.mod", "Read go.mod", "", "Read 2 files"],
  // A path that must not be shown is left out.
  ["read_file", "Read", "Reading a file", "Read a file", "", "Read 2 files"],
  [
    "read_file",
    "Inspect relevant source ranges",
    "Reading relevant source ranges",
    "Read relevant source ranges",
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
    "open_request",
    "pull request #42",
    "Checking pull request #42",
    "Checked pull request #42",
    "Couldn’t check pull request #42",
    "Checked pull request #42",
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

it("says what a shell command is for, where it is one that everybody runs", () => {
  const label = (command: string) => toolLabel([call("bash", command)], true);
  expect(label("rg fee src")).toBe("Searching code");
  expect(label("pnpm run test")).toBe("Running tests");
  expect(label("git diff --stat")).toBe("Checking changes");
  expect(label("git commit -m x")).toBe("Running a command");
});

it("tells the first two things of a run, and only how many calls there were for more", () => {
  const run = [
    call("read_file", "a.ts", false),
    call("search_code", "", false),
    // Another way to search is not another thing.
    call("search_files", "", false),
  ];
  expect(toolLabel(run, false)).toBe("Read a.ts and searched code");
  const more = [...run, call("jira_read", "", false), call("web_fetch", "", false)];
  expect(toolLabel(more, true)).toBe("Reading a.ts and searching code +2 more");
  expect(toolLabel(more, false)).toBe("Used 5 tools");
});

it("tells apart what the agent carried out", () => {
  const [reply, jira, skill] = ["reply", "jira", "skill"].map((what) =>
    call("carry_out", what, false),
  ) as [ToolItem, ToolItem, ToolItem];
  expect(toolLabel([reply, reply], false)).toBe("Sent 2 replies");
  expect(toolLabel([reply, jira], false)).toBe("Sent the reply and changed Jira");
  expect(toolLabel([reply, jira, skill], false)).toBe("Used 3 tools");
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
