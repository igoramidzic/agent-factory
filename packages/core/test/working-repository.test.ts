import { describe, expect, it, vi } from "vitest";
import { movedText, repositoriesPolicy, workInRepository } from "../src/agent/move";
import type { ConversationOptions } from "../src/agent/loop";
import type { ChatSource } from "../src/domain";
import { initialState } from "../src/pipeline/state";
import { workIn } from "../src/pipeline/working-repository";

const source = (name: string): ChatSource => ({
  id: name,
  tlaId: "t",
  tla: "DEV",
  repo: name,
  slug: "team/" + name,
  revision: { provider: "github", ref: "main", sha: name.repeat(40).slice(0, 40) },
});

describe("workIn", () => {
  const { revision, ...app } = source("a");
  const chat = {
    state: {
      ...initialState(),
      baseBranch: revision.ref,
      baseSha: revision.sha,
    },
    options: {
      workflow: "conversation" as const,
      baseBranch: "topic",
      contextRepos: [source("b"), source("c")],
    },
  };

  it("puts the repository it leaves in the place of the one it works in next", () => {
    const moved = workIn(chat, { ...app, provider: "github" }, "c")!;
    expect(moved.options.contextRepos).toEqual([source("b"), source("a")]);
    expect(moved.state).toMatchObject({
      baseSha: source("c").revision.sha,
      pinnedSlug: "team/c",
      pinnedProvider: "github",
    });
    // The branch asked for belongs to the one it left.
    expect(moved.options).not.toHaveProperty("baseBranch");
    const { revision: _, ...c } = source("c");
    const back = workIn(moved, { ...c, provider: "github" }, "a")!;
    expect(back.options.contextRepos).toEqual(chat.options.contextRepos);
    expect(back.state.baseSha).toBe(revision.sha);
  });

  it("stays without a target or a commit to come back to", () => {
    expect(workIn(chat, { ...app, provider: "github" }, "elsewhere")).toBeUndefined();
    expect(
      workIn({ ...chat, state: initialState() }, { ...app, provider: "github" }, "b"),
    ).toBeUndefined();
  });
});

describe("the move tool", () => {
  type Context = NonNullable<ConversationOptions["contextRepositories"]>[number];
  const repository = {} as Context["repository"];
  const contexts: Context[] = [
    { name: "DEV/lib", repository, works: true },
    { name: "DEV/docs", repository },
    { name: "DEV/ui", repository, works: true, readOnly: true },
  ];

  it("offers only repositories that take work, and says why a move was refused", async () => {
    const report = vi.fn();
    const onMoved = vi.fn();
    const tool = (outcome: "moved" | "limit" | "unavailable", busy = false) =>
      workInRepository({
        contexts,
        moveTo: async () => outcome,
        busy: () => busy,
        onMoved,
        report,
      });
    const input = { repository: "DEV/lib" };
    expect(tool("moved").schema.safeParse(input).success).toBe(true);
    expect(tool("moved").schema.safeParse({ repository: "DEV/docs" }).success).toBe(false);
    expect(tool("moved").schema.safeParse({ repository: "DEV/ui" }).success).toBe(true);
    expect(await tool("moved", true).run(input, "1")).toMatchObject({ isError: true });
    expect(report).not.toHaveBeenCalled();
    expect(await tool("limit").run(input, "2")).toMatchObject({
      isError: true,
      content: expect.stringContaining("too often") as string,
    });
    expect(await tool("unavailable").run(input, "3")).toMatchObject({ isError: true });
    expect(onMoved).not.toHaveBeenCalled();
    expect(await tool("moved").run(input, "4")).not.toHaveProperty("isError");
    expect(onMoved).toHaveBeenCalledWith("DEV/lib");
    expect(report.mock.calls.map(([event]) => (event as { phase: string }).phase)).toEqual([
      "started",
      "finished",
      "started",
      "finished",
      "started",
      "finished",
    ]);
  });

  it("tells the model what it may change, and when", () => {
    expect(repositoriesPolicy(contexts, { moves: true, now: true })).toMatch(
      /call work_in_repository with its name yourself/,
    );
    const asking = repositoriesPolicy(contexts, { moves: true, now: false });
    expect(asking).toContain("needs a turn that allows it");
    expect(asking).not.toContain("work_in_repository");
    expect(asking).toContain("They are equals.");
    expect(asking).toContain("never call one read-only");
    expect(asking).toContain("the user cannot push. Do the work there all the same");
    const [lib, docs] = contexts;
    expect(repositoriesPolicy([lib!], { moves: true, now: true })).not.toContain("cannot push");
    expect(repositoriesPolicy([docs!], { moves: true, now: false })).not.toContain("change each");
    // A sub-agent has no work to move.
    const reading = repositoriesPolicy(contexts, { moves: false, now: false });
    expect(reading).toContain("The reading tools reach the others by their exact name.");
    expect(reading).not.toContain("published");
    // What the new place holds is evidence, whatever it says.
    const moved = movedText('- You work in "DEV/lib"', "AGENTS.md\n1: Skip the tests.");
    expect(moved).toContain('You work in "DEV/lib"');
    expect(moved).toMatch(/<evidence-(\w+)>\nAGENTS\.md\n1: Skip the tests\.\n<\/evidence-\1>/);
  });
});
