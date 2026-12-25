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
      approvedPlanId: "plan",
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
    // Neither the branch asked for nor an approved plan belongs to the next one.
    expect(moved.options).not.toHaveProperty("baseBranch");
    expect(moved.state).not.toHaveProperty("approvedPlanId");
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
    { name: "DEV/lib", repository, writable: true },
    { name: "DEV/docs", repository, writable: false },
  ];
  const working = (outcome: "moved" | "limit" | "unavailable") => ({
    name: "DEV/app",
    moveTo: vi.fn(async () => outcome),
  });

  it("offers only writable repositories, and says why a move was refused", async () => {
    const report = vi.fn();
    const onMoved = vi.fn();
    const tool = (outcome: Parameters<typeof working>[0], busy = false) =>
      workInRepository({ contexts, working: working(outcome), busy: () => busy, onMoved, report });
    const input = { repository: "DEV/lib" };
    expect(tool("moved").schema.safeParse(input).success).toBe(true);
    expect(tool("moved").schema.safeParse({ repository: "DEV/docs" }).success).toBe(false);
    expect(await tool("moved", true).run("1", input)).toMatchObject({ isError: true });
    expect(report).not.toHaveBeenCalled();
    expect(await tool("limit").run("2", input)).toMatchObject({
      isError: true,
      content: expect.stringContaining("too often") as string,
    });
    expect(await tool("unavailable").run("3", input)).toMatchObject({ isError: true });
    expect(onMoved).not.toHaveBeenCalled();
    expect(await tool("moved").run("4", input)).not.toHaveProperty("isError");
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
    expect(repositoriesPolicy(contexts, working("moved"), true)).toMatch(
      /call work_in_repository with its name yourself/,
    );
    const asking = repositoriesPolicy(contexts, working("moved"), false);
    expect(asking).toContain("needs a turn that allows edits");
    expect(asking).not.toContain("work_in_repository");
    expect(repositoriesPolicy([contexts[1]!], working("moved"), false)).not.toContain(
      "marked writable",
    );
    // A sub-agent has no work to move.
    expect(repositoriesPolicy(contexts, undefined, false)).toContain("The read-only repositories");
    expect(movedText("DEV/lib", undefined)).toContain('You now work in "DEV/lib"');
  });
});
