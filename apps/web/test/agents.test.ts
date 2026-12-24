import type { EventDto } from "@af/core/api-contract";
import { expect, it } from "vitest";
import { buildTimeline } from "../src/lib/activity";
import {
  AGENT_SHAPES,
  agentDoing,
  agentPace,
  agentShape,
  agentsSummary,
  agentStatus,
  knownAgents,
  reportPreview,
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

it("gives each of a chat's first eight sub-agents its own shape and colour", () => {
  const first = Array.from({ length: 8 }, (_, ordinal) => agentShape(ordinal));
  expect(new Set(first.map(({ shape }) => shape)).size).toBe(8);
  expect(new Set(first.map(({ color }) => color)).size).toBe(8);
  expect(first.slice(0, 3)).toEqual([
    { shape: "pebble", color: "text-chart-1" },
    { shape: "pick", color: "text-chart-5" },
    { shape: "bean", color: "text-chart-3" },
  ]);
  // The ninth starts over, and a number that makes no sense still gets a shape.
  expect(agentShape(8)).toBe(AGENT_SHAPES[0]);
  expect(agentShape(21)).toBe(AGENT_SHAPES[5]);
  expect(agentShape(-1)).toBe(AGENT_SHAPES[7]);
  expect(agentShape(Number.NaN)).toBe(AGENT_SHAPES[0]);
});

it("moves each of a chat's first eight sub-agents at its own pace, from its own point", () => {
  const paces = Array.from({ length: 8 }, (_, ordinal) => agentPace(ordinal));
  expect(new Set(paces.map(({ duration }) => duration)).size).toBe(8);
  expect(new Set(paces.map(({ duration, offset }) => offset / duration)).size).toBe(8);
  expect(agentPace(8)).toEqual(agentPace(0));
  expect(agentPace(Number.NaN)).toEqual(agentPace(0));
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

it("previews every long report as plain words, whatever it starts with", () => {
  const rest = "\n3. **Third.** More.\n4. **Fourth.** More.\n5. **Fifth.** More.\n6. End.";
  // A numbered list whose first point ends in a sentence, and one whose first point runs on.
  const short =
    "1. **Sessions.** They last 30 days.\n2. **Tokens.** Rotated on every visit." + rest;
  const long =
    "1. **Sessions** are created in `createSession` after the password check " +
    "and then stored with the device they were made on " +
    "so that a stolen cookie cannot be replayed from another machine, which is why the " +
    "store keeps a fingerprint beside every entry and compares it on each request it sees" +
    "\n2. **Tokens.** Rotated on every visit." +
    rest;
  expect(reportPreview(short)).toBe(
    "Sessions. They last 30 days. Tokens. Rotated on every visit. Third. More. Fourth. More. Fifth. More. End.",
  );
  const preview = reportPreview(long)!;
  expect(preview.startsWith("Sessions are created in createSession after the password check")).toBe(
    true,
  );
  expect(preview.endsWith("…")).toBe(true);
  expect(preview.length).toBeLessThanOrEqual(281);
  // No list numbers, emphasis marks or code ticks are left in either.
  for (const text of [reportPreview(short)!, preview]) expect(text).not.toMatch(/[*`]|^\d+\./);
});

it("reads headings, lists, quotes, links and tables as words", () => {
  const report = [
    "## Findings",
    "",
    "- [x] Read the [session store](https://example.com/store) and its _tests_",
    "> - Quoted: `snake_case_name` stays whole",
    "",
    "---",
    "",
    "| File | Lines |",
    "| --- | ---: |",
    "| auth.ts | 120 |",
    "```ts",
    "const a = 2 * 3 * 4;",
    "```",
    "<!-- hidden -->Last line.<br>",
  ].join("\n");
  expect(reportPreview(report)).toBe(
    "Findings · Read the session store and its tests · Quoted: snake_case_name stays whole · " +
      "File Lines · auth.ts 120 · const a = 2 * 3 * 4; Last line.",
  );
});

it("shows a brief report whole, with nothing to open", () => {
  expect(reportPreview("Sessions last 30 days.")).toBeUndefined();
  expect(reportPreview("1. One\n2. Two\n3. Three")).toBeUndefined();
  // Long, with nothing in it but marks: it still has a preview to show.
  expect(reportPreview("|\n".repeat(8))).toBe("| | | | | | | |");
});
