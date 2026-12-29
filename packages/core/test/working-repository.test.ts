import { describe, expect, it } from "vitest";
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

  it("puts the one the chat was recorded in into the place of the other", () => {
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
