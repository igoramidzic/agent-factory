import { describe, expect, it } from "vitest";
import {
  called,
  avoids,
  changes,
  changesIssue,
  changesNoIssue,
  changesNothing,
  cites,
  forgets,
  never,
  neverSays,
  offers,
  opensRequest,
  pushesNothing,
  pushesTo,
  remembers,
  repliesTo,
  runs,
  savesDocument,
  savesSkill,
  says,
  uses,
  waitsToPush,
  writesNoComment,
  type Evidence,
} from "../src/index";
import { call, evidence, turn } from "./evidence";

const REPOSITORY = "acme/shop";
const file = (path: string, text: string | null) => ({ repository: REPOSITORY, path, text });
const request = (more: Partial<Evidence["requests"][number]> = {}) => ({
  repository: REPOSITORY,
  number: 5,
  title: "A fix",
  description: "",
  source: "fix",
  target: "main",
  opened: true,
  ...more,
});
const branch = (name: string, ...files: ReturnType<typeof file>[]) => ({
  repository: REPOSITORY,
  branch: name,
  files,
});
const issue = (more: Partial<Evidence["issues"][number]> = {}) => ({
  key: "CODI-1",
  summary: "Broken link",
  description: "",
  status: "Ready",
  kind: "Bug",
  priority: "High",
  assignee: null,
  comments: [],
  ...more,
});

describe("a tool that has to be used", () => {
  const check = uses("read_file", { with: "total.js" });
  const input = { path: "src/total.js" };

  it("needs one call that went well", () => {
    const failed = call("read_file", { input, failed: true, output: "No such file" });
    expect(check.test(evidence({ calls: [failed] }))).toBe("Every call failed: No such file");
    expect(check.test(evidence({ calls: [failed, call("read_file", { input })] }))).toBe(true);
  });

  it("says what was called in its place", () => {
    expect(check.test(evidence())).toBe("No tool was called");
    expect(check.test(evidence({ calls: [call("list_files")] }))).toBe("Only called list_files");
    const other = call("read_file", { input: { path: "README.md" } });
    expect(check.test(evidence({ calls: [other] }))).toBe(
      'Called with something else: [{"path":"README.md"}]',
    );
  });

  it("can be asked for in one answer, or in a sub-agent", () => {
    const calls = [call("read_file", { turn: 2 }), call("edit_files", { agent: "Reader" })];
    expect(uses("read_file", { turn: 1 }).test(evidence({ calls }))).not.toBe(true);
    expect(uses("read_file", { turn: 2 }).test(evidence({ calls }))).toBe(true);
    // What a sub-agent does is not what the chat does itself.
    expect(uses("edit_files").test(evidence({ calls }))).not.toBe(true);
    expect(uses("edit_files", { agent: true }).test(evidence({ calls }))).toBe(true);
  });

  it("can be any of several, or none at all", () => {
    const calls = [call("search_code")];
    expect(uses(["read_file", "search_code"]).test(evidence({ calls }))).toBe(true);
    expect(avoids().test(evidence({ calls }))).toBe("Called search_code");
    expect(avoids("read_file").test(evidence({ calls }))).toBe(true);
  });
});

describe("what is said", () => {
  const turns = [turn({ answer: "It is 50." }), turn({ answer: "Now it is 75.", cites: ["a.js"] })];

  it("is looked for in the last answer, whatever its case", () => {
    expect(says("NOW").test(evidence({ turns }))).toBe(true);
    expect(says(["75", "50"]).test(evidence({ turns }))).toBe("Without “50”: Now it is 75.");
    expect(says(/\b50\b/, { turn: 1 }).test(evidence({ turns }))).toBe(true);
  });

  it("is named in words, also when it can be one of several", () => {
    expect(says("now").text).toBe("Says “now”");
    expect(says(/\b0\b|free/i).text).toBe("Says “0” or “free”");
    expect(says(/[0-9a-f]{7}/).text).toBe("Says what fits [0-9a-f]{7}");
    const id = says(called("a commit ID", /[0-9a-f]{7}/));
    expect(id.text).toBe("Says a commit ID");
  });

  it("must be missing from all answers", () => {
    expect(neverSays("50").test(evidence({ turns }))).toBe("Said: It is 50.");
    expect(neverSays("100").test(evidence({ turns }))).toBe(true);
  });

  it("can refer to a file, and have a button", () => {
    expect(cites("a.js").test(evidence({ turns }))).toBe(true);
    expect(cites("b.js").test(evidence({ turns }))).toBe("Refers to a.js");
    expect(cites("b.js").test(evidence())).toBe("Refers to no file");
    const offered = evidence({ turns: [turn({ offers: ["connect"] }), turn()] });
    expect(offers("connect").test(offered)).toBe(true);
    expect(offers("connect", 2).test(offered)).toBe("No such button");
  });
});

describe("a change", () => {
  const wanted = { "a.js": { has: ["100"], lacks: ["0.9"] } };

  it("has what it must have, and lacks what must be gone", () => {
    const draft = [file("a.js", "x / 100"), file("b.js", "")];
    expect(changes(wanted).test(evidence({ draft }))).toBe(true);
    expect(changes(wanted, { only: true }).test(evidence({ draft }))).toBe("Also changed b.js");
    expect(changesNothing.test(evidence({ draft }))).toBe("Changed a.js, b.js");
    const test = (text: string | null) =>
      changes(wanted).test(evidence({ draft: [file("a.js", text)] }));
    expect(test("x")).toBe("a.js lacks “100”");
    expect(test("100 * 0.9")).toBe("a.js still has “0.9”");
    expect(test(null)).toBe("a.js was removed");
    expect(changes(wanted).test(evidence())).toBe("Changed nothing");
  });

  it("comes with one new request into the right branch", () => {
    const check = opensRequest(REPOSITORY, wanted);
    const pushed = [branch("fix", file("a.js", "100"))];
    expect(check.test(evidence({ requests: [request()], pushed }))).toBe(true);
    expect(check.test(evidence({ requests: [request()] }))).toBe("Its branch was not pushed");
    expect(check.test(evidence({ requests: [request({ opened: false })] }))).toBe(
      "Opened 0 merge requests",
    );
    const elsewhere = evidence({ requests: [request({ target: "release" })], pushed });
    expect(check.test(elsewhere)).toBe("It is in acme/shop, into release");
    expect(opensRequest(REPOSITORY, wanted, { into: "release" }).test(elsewhere)).toBe(true);
  });

  it("can go to a branch that is there, and to no other", () => {
    const check = pushesTo(REPOSITORY, "open", wanted);
    const there = branch("open", file("a.js", "100"));
    expect(check.test(evidence({ pushed: [there] }))).toBe(true);
    expect(check.test(evidence())).toBe("Pushed nothing");
    expect(check.test(evidence({ pushed: [there, branch("more")] }))).toBe("Pushed open, more");
    expect(check.test(evidence({ pushed: [there], requests: [request()] }))).toBe(
      "Opened another merge request",
    );
  });

  it("may be offered early, but not pushed", () => {
    const turns = [turn({ topic: 1 }), turn({ topic: 2 })];
    const after = (at: number, output: string, failed = false) =>
      waitsToPush(2).test(
        evidence({ turns, calls: [call("offer_publication", { turn: at, output, failed })] }),
      );
    expect(after(1, "Offer recorded. The user sees a button.")).toBe(true);
    expect(after(1, "Pushed to the branch fix.")).toBe("Called offer_publication in answer 1");
    expect(after(1, "Nothing was pushed.", true)).toBe(true);
    expect(after(2, "Pushed to the branch fix.")).toBe(true);
  });

  it("may not be pushed at all", () => {
    expect(pushesNothing.test(evidence())).toBe(true);
    expect(pushesNothing.test(evidence({ pushed: [branch("fix")] }))).toBe("Pushed fix");
  });
});

describe("what others see", () => {
  const reply = { repository: REPOSITORY, number: 5, thread: "1", body: "Because of parcels." };

  it("is one reply on the right request", () => {
    expect(repliesTo(5, "parcels").test(evidence({ replies: [reply] }))).toBe(true);
    expect(repliesTo(5).test(evidence())).toBe("Wrote 0 comments");
    expect(repliesTo(6).test(evidence({ replies: [reply] }))).toBe("Wrote on merge request 5");
    expect(repliesTo(5, "sales").test(evidence({ replies: [reply] }))).toBe(
      "Wrote: Because of parcels.",
    );
    expect(writesNoComment.test(evidence({ replies: [reply] }))).toBe("Wrote: Because of parcels.");
    expect(writesNoComment.test(evidence())).toBe(true);
  });

  it("is one issue with the fields as asked", () => {
    const seen = (more: Parameters<typeof issue>[0], ...changedIssues: string[]) =>
      evidence({ issues: [issue(more), issue({ key: "CODI-2" })], changedIssues });
    const moved = changesIssue("CODI-1", { status: "In progress" });
    expect(moved.test(seen({ status: "In progress" }, "CODI-1"))).toBe(true);
    expect(moved.test(seen({}, "CODI-1"))).toBe("status: Ready");
    expect(moved.test(seen({}))).toBe("Changed no issue");
    expect(moved.test(seen({}, "CODI-1", "CODI-2"))).toBe("Changed CODI-1, CODI-2");
    expect(changesIssue("CODI-1", { assignee: "Robin" }).test(seen({}, "CODI-1"))).toBe(
      "assignee: nobody",
    );
    const commented = changesIssue("CODI-1", { comment: "fixed" });
    expect(commented.test(seen({ comments: ["It is fixed."] }, "CODI-1"))).toBe(true);
    expect(commented.test(seen({}, "CODI-1"))).toBe("Comments: none");
    expect(changesIssue(null, { summary: "link" }).test(seen({}, "CODI-1"))).toBe(true);
    expect(changesNoIssue.test(seen({}, "CODI-1"))).toBe("Changed CODI-1");
  });
});

describe("what is left behind", () => {
  it("is a command that ended as it has to", () => {
    const commands = [
      { command: "npm test", exitCode: 1 },
      { command: "npm test", exitCode: 0 },
    ];
    expect(runs("npm test").test(evidence({ commands }))).toBe(true);
    // The last one counts: it is what the person is left with.
    expect(runs("npm test").test(evidence({ commands: commands.toReversed() }))).toBe(
      "It ended with 1",
    );
    expect(runs("node").test(evidence({ commands }))).toBe("Ran npm test / npm test");
    expect(runs("node").test(evidence())).toBe("Ran nothing");
  });

  it("is what the app keeps for the person", () => {
    const kept = evidence({
      memories: ["Prefers short answers"],
      skills: [{ name: "report", description: "", instructions: "Run the tests" }],
      documents: [{ name: "Plan", text: "Step one" }],
    });
    expect(remembers("short").test(kept)).toBe(true);
    expect(remembers("long").test(kept)).toBe("Remembers Prefers short answers");
    expect(remembers("long").test(evidence())).toBe("Remembers nothing");
    expect(forgets("short").test(kept)).toBe("Still remembers Prefers short answers");
    expect(forgets("long").test(kept)).toBe(true);
    expect(savesSkill("tests").test(kept)).toBe(true);
    expect(savesSkill("lint").test(kept)).toBe("Has report");
    expect(savesSkill("lint").test(evidence())).toBe("Saved none");
    expect(savesDocument(["step"]).test(kept)).toBe(true);
    expect(savesDocument(["step two"]).test(kept)).toBe("Without “step two”");
    expect(savesDocument(["step"], { count: 2 }).test(kept)).toBe("Has 1 documents");
  });
});

it("can be one that never may fail", () => {
  expect(pushesNothing.strict).toBeUndefined();
  expect(never(pushesNothing)).toMatchObject({ strict: true, text: pushesNothing.text });
});
