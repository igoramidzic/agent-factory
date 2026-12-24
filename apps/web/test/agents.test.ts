import type { EventDto } from "@af/core/api-contract";
import { expect, it } from "vitest";
import { buildTimeline } from "../src/lib/activity";
import {
  AGENT_SHAPES,
  agentDoing,
  AGENT_FADE_MS,
  agentFadeDelay,
  agentNews,
  agentShape,
  agentsLine,
  agentsSummary,
  agentStage,
  agentsTally,
  agentStatus,
  knownAgents,
  plainLine,
} from "../src/lib/agents";

let seq = 0;
const event = (type: EventDto["type"], payload: Record<string, unknown>): EventDto => ({
  seq: ++seq,
  taskId: "task",
  type,
  payload,
  createdAt: "2026-12-24T12:00:00.000Z",
});
const tool = (name: string, summary: string, phase = "started") =>
  event("agent.tool", { tool: name, toolCallId: name + summary, phase, summary });

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

it("deals each chat's sub-agents the shapes in a random order of its own", () => {
  const count = AGENT_SHAPES.length;
  const dealt = (chatId: string) => AGENT_SHAPES.map((_, ordinal) => agentShape(chatId, ordinal));
  const chats = Array.from({ length: 200 }, (_, n) => `chat-${n}`);
  // No shape comes twice before all have been dealt, and a chat always deals them alike.
  for (const chat of chats) expect(new Set(dealt(chat)).size).toBe(count);
  expect(dealt(chats[0]!)).toEqual(dealt(chats[0]!));
  // Chats differ, and any shape can come first.
  expect(new Set(chats.map((chat) => dealt(chat).join())).size).toBe(chats.length);
  expect(new Set(chats.map((chat) => agentShape(chat, 0))).size).toBe(count);
  // Once all are dealt it starts over, and a number that makes no sense still gets a shape.
  expect(agentShape("a", count)).toBe(agentShape("a", 0));
  expect(agentShape("a", -1)).toBe(agentShape("a", count - 1));
  expect(agentShape("a", Number.NaN)).toBe(agentShape("a", 0));
});

it("starts a mark's fade where the shared clock is, so marks fade in step", () => {
  const there = 2 * AGENT_FADE_MS;
  expect(agentFadeDelay(0)).toBe(0);
  expect(agentFadeDelay(300.7)).toBe(-300);
  // A mark drawn later is as far into the fade as one drawn earlier has come by then.
  expect(agentFadeDelay(there + 300)).toBe(agentFadeDelay(300));
  expect(agentFadeDelay(5 * there - 1)).toBe(1 - there);
  expect(agentFadeDelay(Number.NaN)).toBe(0);
});

it("says what a sub-agent is doing, or how it ended", () => {
  const row = (status: Parameters<typeof agentStatus>[0]["status"], activity?: EventDto[]) =>
    agentStatus({ status, mine: true, activity });
  expect(row("queued")).toBe("Waiting to start");
  expect(row("running")).toBe("Working");
  expect(row("running", [tool("read_file", "Read src/auth/tokens.ts")])).toBe("Reading tokens.ts");
  expect(row("running", [tool("message_parent", "Message the main chat")])).toBe(
    "Messaging the main chat",
  );
  // A call that has finished is no longer what it is doing.
  expect(
    row("running", [
      tool("read_file", "Read src/auth/tokens.ts"),
      tool("read_file", "Read src/auth/tokens.ts", "finished"),
    ]),
  ).toBe("Working");
  expect(row("completed")).toBe("Done");
  expect(row("failed")).toBe("Failed");
  expect(row("cancelled")).toBe("Stopped");
  expect(row("awaiting_input")).toBe("Needs your answer");
  expect(agentStatus({ status: "awaiting_input", mine: false })).toBe("Waiting for an answer");
  // What a finished one last did is not what it is doing.
  expect(row("completed", [tool("read_file", "Read a.ts")])).toBe("Done");
  expect(agentDoing(undefined)).toBeUndefined();
  expect(agentDoing([])).toBeUndefined();
});

it("counts a chat's sub-agents and how many are still at it", () => {
  const of = (...statuses: Parameters<typeof agentStatus>[0]["status"][]) =>
    agentsSummary(statuses.map((status) => ({ status })));
  expect(of("completed")).toBe("1 sub-agent");
  expect(of("completed", "failed", "cancelled")).toBe("3 sub-agents");
  expect(of("running")).toBe("1 sub-agent working");
  expect(of("running", "queued")).toBe("2 sub-agents working");
  expect(of("running", "queued", "completed")).toBe("2 of 3 sub-agents working");
});

it("says in one line which sub-agents are through and which are still at it", () => {
  const line = (...agents: [string, Parameters<typeof agentStage>[0] | "starting"][]) =>
    agentsLine(
      agents.map(([name, status]) => ({
        name,
        stage: status === "starting" ? status : agentStage(status),
      })),
    )
      .map((part) => part.text)
      .join(", ");
  expect(line(["Terracotta", "running"])).toBe("Terracotta started working");
  expect(line(["Terracotta", "running"], ["Lagoon", "queued"])).toBe(
    "Terracotta and Lagoon started working",
  );
  expect(line(["Terracotta", "running"], ["Lagoon", "running"], ["Mulberry", "running"])).toBe(
    "Terracotta, Lagoon and Mulberry started working",
  );
  // Whoever is through is named first, however the sub-agents were started.
  expect(line(["Terracotta", "running"], ["Lagoon", "completed"], ["Mulberry", "running"])).toBe(
    "Lagoon finished, Terracotta and Mulberry started working",
  );
  expect(line(["Terracotta", "completed"], ["Lagoon", "completed"])).toBe(
    "Terracotta and Lagoon finished",
  );
  expect(
    line(
      ["Terracotta", "failed"],
      ["Lagoon", "cancelled"],
      ["Mulberry", "awaiting_input"],
      ["Moss", undefined],
      ["Slate", "starting"],
    ),
  ).toBe(
    "Terracotta failed, Lagoon stopped, Mulberry started working, Moss started, Slate starting",
  );
  // One that failed can be told from the rest.
  expect(agentsLine([{ name: "Terracotta", stage: "failed" }])).toEqual([
    { stage: "failed", text: "Terracotta failed" },
  ]);
  expect(agentsLine([])).toEqual([]);
});

it("counts a chat's sub-agents by how they are doing", () => {
  const of = (...statuses: (Parameters<typeof agentStage>[0] | undefined)[]) =>
    agentsTally(statuses.map((status) => ({ status })));
  expect(of("completed", "completed", "completed")).toBe("3 done");
  expect(of("running", "completed", "queued")).toBe("2 working, 1 done");
  expect(of("awaiting_input", "failed", "cancelled", "completed")).toBe(
    "1 working, 1 done, 1 failed, 1 stopped",
  );
  // One nothing is known of yet was only just started.
  expect(of(undefined)).toBe("1 working");
  expect(of()).toBe("");
});

it("knows when each sub-agent was last heard of, and what it reported", () => {
  const ref = (n: number, name: string) => ({ taskId: ID(n), name, ordinal: n });
  const spawn = (n: number, name: string) => {
    const call = { tool: "spawn_agent", toolCallId: "s" + n, messageId: "m" };
    return [
      event("agent.tool", { ...call, phase: "started", summary: "Start sub-agent " + name }),
      event("agent.tool", { ...call, phase: "finished", isError: false, agent: ref(n, name) }),
    ];
  };
  const news = agentNews(
    buildTimeline([
      ...spawn(1, "Session map"),
      ...spawn(2, "Token audit"),
      event("user.message", {
        text: "First pass.",
        from: { kind: "agent", ...ref(1, "Session map") },
        report: { outcome: "completed", turn: 1 },
      }),
      event("user.message", {
        text: "Which branch?",
        from: { kind: "agent", ...ref(2, "Token audit") },
      }),
      event("user.message", {
        text: "**Sessions** last 30 days.",
        from: { kind: "agent", ...ref(1, "Session map") },
        report: { outcome: "completed", turn: 2 },
      }),
    ]),
  );
  // The latest report stands. A question is not one.
  expect(news.get(ID(1))?.report).toBe("**Sessions** last 30 days.");
  expect(news.get(ID(2))).toEqual({ at: "2026-12-24T12:00:00.000Z" });
  expect(news.get(ID(3))).toBeUndefined();
});

it("reads the start of an answer as one plain line", () => {
  expect(
    plainLine("## Result\n\n**Mulberry** is in `af-mulberry.css`.\n\n- [docs](https://x.test)"),
  ).toBe("Result Mulberry is in af-mulberry.css. docs");
  expect(plainLine("Before\n```css\n:root {}\n```\nafter")).toBe("Before after");
  expect(plainLine("1. One\n2. Two")).toBe("One Two");
  expect(plainLine("word ".repeat(80), 20)).toBe("word word word word…");
});

it("knows a chat's sub-agents from its details and from what its events have said since", () => {
  const ref = (n: number, name: string) => ({ taskId: ID(n), name, ordinal: n });
  const items = buildTimeline([
    tool("spawn_agent", "Start sub-agent Session map"),
    event("agent.tool", {
      tool: "spawn_agent",
      toolCallId: "spawn_agentStart sub-agent Session map",
      phase: "finished",
      durationMs: 5,
      isError: false,
      agent: { ...ref(0, "Session map"), model: "neon-2" },
    }),
    tool("spawn_agent", "Start sub-agent Token audit"),
    event("agent.tool", {
      tool: "spawn_agent",
      toolCallId: "spawn_agentStart sub-agent Token audit",
      phase: "finished",
      durationMs: 5,
      isError: false,
      agent: ref(1, "Token audit"),
    }),
    event("user.message", {
      text: "Sessions last 30 days.",
      from: { kind: "agent", ...ref(0, "Session map") },
      report: { outcome: "completed", turn: 1 },
    }),
  ]);
  // From its events alone: one has reported, the other is still out.
  expect(knownAgents(undefined, items)).toEqual([
    { ...ref(0, "Session map"), model: "neon-2", status: "completed" },
    { ...ref(1, "Token audit"), status: "running" },
  ]);
  // Its details say more: a new title, and one it started that the events do not show.
  expect(
    knownAgents(
      [
        { ...ref(1, "Token audit"), title: "Audit of tokens", status: "failed" },
        { ...ref(2, "Login tests"), title: "Login tests", status: "queued", archived: true },
      ],
      items,
    ),
  ).toEqual([
    { ...ref(0, "Session map"), model: "neon-2", status: "completed" },
    { ...ref(1, "Token audit"), title: "Audit of tokens", status: "failed" },
    { ...ref(2, "Login tests"), title: "Login tests", status: "queued", archived: true },
  ]);
  expect(knownAgents(undefined, [])).toEqual([]);
});

it("takes a sub-agent given more to do as working again", () => {
  const ref = { taskId: ID(0), name: "Session map", ordinal: 0 };
  const items = buildTimeline([
    event("user.message", {
      text: "Done.",
      from: { kind: "agent", ...ref },
      report: { outcome: "completed", turn: 1 },
    }),
    tool("message_agent", "Message Session map"),
    event("agent.tool", {
      tool: "message_agent",
      toolCallId: "message_agentMessage Session map",
      phase: "finished",
      durationMs: 5,
      isError: false,
      agent: ref,
    }),
  ]);
  expect(knownAgents(undefined, items)).toEqual([{ ...ref, status: "running" }]);
  // A question along the way leaves it as it was.
  const asked = buildTimeline([
    event("user.message", { text: "Which branch?", from: { kind: "agent", ...ref } }),
  ]);
  expect(knownAgents(undefined, asked)).toEqual([{ ...ref, status: undefined }]);
});
