import { describe, expect, it, vi } from "vitest";
import {
  closeWith,
  proposalOffer,
  proposalText,
  runConversation,
  type CarriedOut,
  type OpenProposal,
  type Proposed,
  type RepositoryToolActivity,
} from "../src";
import { ScriptedModel, type ScriptedTurn } from "../src/testing";

const reply = (more: Partial<Extract<Proposed, { action: "reply" }>> = {}) =>
  ({
    action: "reply",
    repoId: "r1",
    number: 42,
    url: "https://host.test/pull/42",
    thread: "t1",
    to: { author: "sam", body: "Rename this?", url: "https://host.test/pull/42#1" },
    body: "It matches the API.\n\nSee `docs`.",
    ...more,
  }) as Extract<Proposed, { action: "reply" }>;

describe("a proposal in an answer", () => {
  it("shows exactly what would be sent, as a quote", () => {
    expect(proposalText(reply())).toBe(
      "I’d reply to [sam’s comment](<https://host.test/pull/42#1>):\n\n> It matches the API.\n>\n> See `docs`.",
    );
    // Nobody can make their name into formatting.
    expect(proposalText(reply({ to: { author: "a](b)*", body: "", url: null } }))).toContain(
      "reply to a\\]\\(b\\)\\*’s comment:",
    );
  });

  it("closes the answer, in place of the agent's own line that leads to it", () => {
    const shown = proposalText(reply());
    expect(closeWith("Pushed.\n", shown)).toBe("Pushed.\n\n" + shown);
    expect(closeWith("Pushed.\n\nI’d reply to Sam:\n", shown)).toBe("Pushed.\n\n" + shown);
    expect(closeWith("My reply:", shown)).toBe(shown);
    // What leads to something of its own stays.
    const list = "Changed:\n- the name\n- the docs:";
    expect(closeWith(list, shown)).toBe(list + "\n\n" + shown);
  });

  it("shows text as written when formatting would hide a part of it", () => {
    const body = "Fine.\n\n[hidden]: https://host.test 'Not shown'\n```\ncode\n```";
    expect(proposalText(reply({ body }))).toContain(
      "\n\n> ````\n> Fine.\n>\n> [hidden]: https://host.test 'Not shown'\n> ```\n> code\n> ```\n> ````",
    );
  });

  it.each<[Proposed, string, string, string]>([
    [
      { action: "comment", issue: "APP-1", body: "Done." },
      "I’d add this comment to APP-1:\n\n> Done.",
      "Send now",
      "Add the comment to APP-1.",
    ],
    [
      { action: "transition", issue: "APP-1", transitionId: "5", transitionName: "Done" },
      "I’d move APP-1 to “Done”.",
      "Move now",
      "Move APP-1 as you suggest.",
    ],
    [
      { action: "create", project: "APP", issueType: "Bug", summary: "Broken", assignee: "u1" },
      "I’d create this issue in APP:\n\n> **Broken**\n>\n> Type: Bug\n> Assignee: u1",
      "Create now",
      "Create the issue in APP.",
    ],
    [
      { action: "update", issue: "APP-1", description: "New", assignee: null },
      "I’d change APP-1 to this:\n\n> New\n>\n> Assignee: nobody",
      "Update now",
      "Make the change to APP-1.",
    ],
    [
      {
        action: "skill",
        name: "tidy",
        description: "Tidy up.",
        instructions: "1. Tidy",
        revision: false,
      },
      "This is the skill, `/tidy`:\n\n> *Tidy up.*\n>\n> 1. Tidy",
      "Save now",
      "Save the skill.",
    ],
  ])("says what $action would do, and what the button says", (proposed, text, label, message) => {
    expect(proposalText(proposed)).toBe(text);
    expect(proposalOffer([proposed])).toEqual({ label, message });
  });

  it("asks for several at once", () => {
    const comment: Proposed = { action: "comment", issue: "APP-1", body: "Done." };
    expect(proposalOffer([])).toBeUndefined();
    expect(proposalOffer([reply(), reply()])?.message).toBe("Send the replies.");
    expect(proposalOffer([comment, comment])?.message).toBe("Make these changes in Jira.");
    expect(proposalOffer([comment, reply()])?.message).toBe(
      "Send the reply and make the changes in Jira.",
    );
  });
});

const carry = (proposal = "P1"): ScriptedTurn => [{ tool: "carry_out", input: { proposal } }];

/** A turn whose agent proposed a reply before, and does what `turns` say. */
async function asked(
  prompt: string,
  verdict: string,
  turns: ScriptedTurn[],
  more: { open?: Partial<OpenProposal>; came?: CarriedOut; steer?: string } = {},
) {
  const model = new ScriptedModel((_, request) =>
    request.system.startsWith("Classify user intent") ? [[{ text: verdict }]] : turns,
  );
  const events: RepositoryToolActivity[] = [];
  const carryOut = vi.fn(async (): Promise<CarriedOut> => more.came ?? { outcome: "done" });
  let { steer } = more;
  await runConversation({
    prompt,
    history: [{ role: "assistant", content: "I’d reply to sam:\n\n> PRIVATE TEXT" }],
    signal: new AbortController().signal,
    model: model.languageModel("chat"),
    onText: async () => {},
    onActivity: async (event) => {
      events.push(event);
    },
    takeSteering: () => {
      const next = steer ? { text: steer } : undefined;
      steer = undefined;
      return Promise.resolve(next);
    },
    proposals: {
      list: [
        {
          label: "P1",
          kind: "reply",
          name: "a reply to a code review comment",
          text: "PRIVATE TEXT",
          latest: true,
          ...more.open,
        },
      ],
      carryOut,
    },
  });
  return {
    model,
    carryOut,
    events,
    checks: model.requests.filter(({ system }) => system.includes("Return exactly GO")),
    told: JSON.stringify(model.requests.at(-1)!.messages),
  };
}

describe("carrying out a proposal", () => {
  it("does it when the requester's own message asks for it, and learns what came of it", async () => {
    const { carryOut, checks, told, events, model } = await asked(
      "Send the reply.",
      "GO",
      [carry(" p1 "), carry(), [{ text: "Sent." }]],
      { came: { outcome: "done", url: "https://host.test/pull/42#2" } },
    );
    expect(carryOut).toHaveBeenCalledExactlyOnceWith("P1");
    expect(told).toContain("Done. It is at https://host.test/pull/42#2");
    expect(told).toContain("carried out already");
    // The check sees the requester's words, and neither the text nor anything the agent said.
    expect(checks).toHaveLength(1);
    expect(checks[0]!.tools).toEqual([]);
    expect(checks[0]!.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Send the reply." }] },
    ]);
    expect(checks[0]!.system).toContain("a reply to a code review comment");
    expect(JSON.stringify(checks)).not.toContain("PRIVATE TEXT");
    expect(model.requests[0]!.system).toContain("call carry_out with its label at once");
    expect(events).toEqual([
      expect.objectContaining({ tool: "carry_out", phase: "started", summary: "reply" }),
      expect.objectContaining({ phase: "finished", summary: "reply", isError: false }),
    ]);
    expect(JSON.stringify(events)).not.toContain("PRIVATE TEXT");
  });

  it.each([
    { when: "the check says no", verdict: "DENY" },
    { when: "the check answers anything else", verdict: "GO ahead" },
    { when: "the requester wrote more meanwhile", verdict: "GO", steer: "Wait" },
  ])("does nothing when $when", async ({ verdict, steer }) => {
    const { carryOut, told, events } = await asked(
      "Hm.",
      verdict,
      [carry("P7"), carry(), [{ text: "Not yet." }]],
      { ...(steer && { steer }) },
    );
    expect(carryOut).not.toHaveBeenCalled();
    expect(told).toContain("does not clearly ask for this");
    expect(events).toEqual([]);
  });

  it("does nothing for a label it does not know", async () => {
    const unknown = await asked("Send it", "GO", [carry("P7"), [{ text: "Hm." }]]);
    expect(unknown.carryOut).not.toHaveBeenCalled();
    expect(unknown.told).toContain("Use one of these labels: P1");
  });

  it("does not repeat what a turn did before it started again", async () => {
    const { carryOut, told } = await asked("Send it", "GO", [carry(), [{ text: "Sent." }]], {
      open: { came: { outcome: "unknown" } },
    });
    expect(carryOut).not.toHaveBeenCalled();
    expect(told).toContain("may or may not have arrived");
  });

  it.each<[CarriedOut, string, number]>([
    [{ outcome: "refused" }, "Refused. Nothing was changed there.", 1],
    [{ outcome: "unknown" }, "Never send it again by yourself", 1],
    [{ outcome: "disconnected", reason: "Jira is not connected." }, "Jira is not connected.", 2],
    [{ outcome: "gone" }, "can no longer be done", 2],
    [{ outcome: "newer" }, "wrote something more", 2],
  ])("says what came of it: %o", async (came, said, times) => {
    const { carryOut, told, events } = await asked(
      "Send it",
      "GO",
      [carry(), carry(), [{ text: "So." }]],
      { came },
    );
    expect(told).toContain(said);
    // Only what was never sent can be tried once more.
    expect(carryOut).toHaveBeenCalledTimes(times);
    expect(events.at(-1)).toMatchObject({ phase: "finished", isError: true });
  });
});
