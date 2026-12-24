// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { EventDto, TaskDetailDto } from "@af/core/api-contract";
import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AgentShape } from "../src/components/agent-shape";
import { KnownAgents, WorkingAgents } from "../src/components/agents";
import { Timeline } from "../src/components/timeline";
import { applyTaskChange } from "../src/lib/task-updates";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const at = "2026-12-24T12:00:00.000Z";
const ref = (n: number, name: string) => ({ taskId: ID(n), name, ordinal: n - 1 });
const MAP = ref(1, "Session map");
const AUDIT = ref(2, "Token audit");

let seq = 0;
const event = (type: EventDto["type"], payload: Record<string, unknown>): EventDto => ({
  seq: ++seq,
  taskId: ID(0),
  type,
  payload,
  createdAt: at,
});
const spawn = (agent: ReturnType<typeof ref>, result: Record<string, unknown> = { agent }) => {
  const call = { tool: "spawn_agent", toolCallId: agent.taskId, messageId: "m" };
  return [
    event("agent.tool", { ...call, phase: "started", summary: "Start sub-agent " + agent.name }),
    event("agent.tool", { ...call, phase: "finished", durationMs: 9, isError: false, ...result }),
  ];
};

function openTask(
  task: TaskDetailDto,
  events: EventDto[],
  client: Partial<AgentFactoryClient> = {},
) {
  vi.stubGlobal("scrollTo", vi.fn());
  return renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${task.id}`,
    client: {
      getTask: async () => task,
      listEvents: async () => ({ events }),
      async *streamEvents() {
        yield* [];
      },
      ...client,
    },
  });
}

const activity = async () => within(await screen.findByRole("list", { name: "Activity" }));

// Both open with a numbered list. The first point of one ends in a sentence, the other's runs on.
const REST = "\n3. **Third.** More.\n4. **Fourth.** More.\n5. **Fifth.** More.\n6. **Sixth.** End.";
const SESSIONS = "1. **Sessions.** They last 30 days.\n2. **Renewal.** On every visit." + REST;
const TOKENS =
  "1. **Tokens** are minted in `mintToken` after the session check and then stored with the " +
  "device they were made on so that a stolen cookie cannot be replayed from another machine " +
  "which is why the store keeps a fingerprint beside every entry and compares it on each request" +
  "\n2. **Rotation.** On every visit." +
  REST;

const parent = taskDetail({
  id: ID(0),
  title: "How does sign-in work?",
  prompt: "How does sign-in work? Use sub-agents.",
  workflow: "conversation",
  status: "completed",
  agents: [
    { ...MAP, model: "neon-2", title: "Session map", status: "completed" },
    { ...AUDIT, title: "Audit of tokens", status: "failed" },
    { ...ref(4, "Old notes"), title: "Old notes", status: "completed", archived: true },
  ],
});

const parentEvents = () => [
  event("agent.tool", { messageId: "m", tool: "read_file", summary: "Read src/auth.ts" }),
  event("agent.tool", { messageId: "m", tool: "read_file", phase: "finished" }),
  ...spawn({ ...MAP, model: "neon-2" } as ReturnType<typeof ref>),
  ...spawn(AUDIT),
  ...spawn(ref(3, "Login tests"), {
    isError: true,
    error: "This chat already has 2 sub-agents working. Wait for one to finish, then ask again.",
  }),
  event("agent.message", { messageId: "m", role: "author", text: "Two are on it." }),
  event("task.completed", {
    messageId: "m",
    turn: 1,
    summary: "Two are on it.",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    timing: { totalMs: 4000, firstTokenMs: null, firstReadMs: null, firstAnswerMs: null },
  }),
  event("user.message", {
    text: SESSIONS,
    from: { kind: "agent", ...MAP },
    report: { outcome: "completed", turn: 1 },
  }),
  event("user.message", {
    text: TOKENS,
    from: { kind: "agent", ...AUDIT },
    report: { outcome: "failed", turn: 1 },
  }),
  event("user.message", { text: "Which branch should I read?", from: { kind: "agent", ...MAP } }),
];

it("names the sub-agents a chat started in one line, each a way into its own chat", async () => {
  openTask(parent, parentEvents());
  const list = await activity();
  const started = within(list.getByRole("list", { name: "Started sub-agents" }));
  // The reads that came first are summed up in one line, and the start is not among them.
  list.getByRole("button", { name: /Worked for/ });
  const map = started.getByRole("link", { name: "Session map" });
  expect(map.getAttribute("href")).toBe(`/c/${ID(1)}`);
  expect(map.title).toBe("Neon 2");
  // Its chat was renamed since.
  const audit = started.getByRole("link", { name: "Audit of tokens" });
  expect(audit.getAttribute("href")).toBe(`/c/${ID(2)}`);
  expect(started.getAllByRole("link")).toHaveLength(2);
  // Both are done, so none is shown at work.
  expect(screen.queryByRole("list", { name: "Working sub-agents" })).toBeNull();
  // One that could not be started is a line under them, without the advice meant for the agent.
  const refused = list.getByText("Couldn’t start Login tests.").parentElement!;
  expect(refused.textContent).toContain("This chat already has 2 sub-agents working.");
  expect(refused.textContent).not.toContain("ask again");
  expect(started.queryByText("Login tests")).toBeNull();
});

it("previews every long report the same way, and opens it on request", async () => {
  const user = userEvent.setup();
  openTask(parent, parentEvents());
  const list = await activity();
  const done = within(list.getByRole("article", { name: "Session map reported" }));
  const failed = within(list.getByRole("article", { name: "Audit of tokens failed" }));
  // Plain words from where each starts, whatever its first point looks like.
  done.getByText(/^Sessions\. They last 30 days\. Renewal\. On every visit\./);
  failed.getByText(/^Tokens are minted in mintToken after the session check/);
  for (const report of [done, failed]) {
    expect(report.queryByRole("list")).toBeNull();
    report.getByRole("button", { name: "Show more" });
    // It is the sub-agent's, so nothing offers it as the person's own message.
    expect(report.queryByRole("button", { name: "Copy message" })).toBeNull();
  }
  expect(done.getByRole("link", { name: "Session map" }).getAttribute("href")).toBe(`/c/${ID(1)}`);

  await user.click(failed.getByRole("button", { name: "Show more" }));
  expect(within(failed.getByRole("list")).getAllByRole("listitem")).toHaveLength(6);
  expect(failed.getByText("mintToken").tagName).toBe("CODE");
  expect(failed.queryByText(/^Tokens are minted in mintToken after/)).toBeNull();
  await user.click(failed.getByRole("button", { name: "Show less" }));
  expect(failed.queryByRole("list")).toBeNull();
  // The other stayed as it was.
  done.getByRole("button", { name: "Show more" });

  // A question along the way is short, so it is there whole.
  const asked = within(list.getByRole("article", { name: "Session map asked" }));
  asked.getByText("Which branch should I read?");
  expect(asked.queryByRole("button")).toBeNull();
  // Only the request that opened the chat is the person's own.
  expect(screen.getAllByText("You")).toHaveLength(1);
});

it("shows what a sub-agent passed on as a message, not as a question", async () => {
  openTask(parent, [
    ...parentEvents(),
    event("user.message", { text: "6", from: { kind: "agent", ...MAP }, note: true }),
  ]);
  const list = await activity();
  within(list.getByRole("article", { name: "Session map sent a message" })).getByText("6");
  // The one that did ask still says so.
  list.getByRole("article", { name: "Session map asked" });
});

it("lists a chat's sub-agents with its details, leaving out the archived", async () => {
  const user = userEvent.setup();
  openTask(parent, parentEvents());
  await user.click(await screen.findByRole("button", { name: "Chat details" }));
  const details = within(await screen.findByRole("dialog", { name: "Chat details" }));
  const listed = within(details.getByRole("region", { name: "Sub-agents" }));
  expect(
    listed.getAllByRole("link").map((link) => [link.getAttribute("href"), link.textContent]),
  ).toEqual([
    [`/c/${ID(1)}`, "Session mapDone"],
    [`/c/${ID(2)}`, "Audit of tokensFailed"],
  ]);
});

it("names a working sub-agent in the details without what it is doing", async () => {
  const user = userEvent.setup();
  openTask(
    taskDetail({
      ...parent,
      agents: [
        { ...MAP, title: "Session map", status: "running" },
        { ...AUDIT, title: "Audit of tokens", status: "awaiting_input" },
      ],
    }),
    parentEvents(),
  );
  await user.click(await screen.findByRole("button", { name: "Chat details" }));
  const details = within(await screen.findByRole("dialog", { name: "Chat details" }));
  const listed = within(details.getByRole("region", { name: "Sub-agents" }));
  const [working, waiting] = listed.getAllByRole("link");
  expect(working!.textContent).toBe("Session map");
  expect(working!.querySelector("[class*=animate-swell]")).not.toBeNull();
  // One that is held up still says so.
  expect(waiting!.textContent).toBe("Audit of tokensWaiting for an answer");
});

it("says in a sub-agent's chat which chat started it and what that chat wrote", async () => {
  const agent = taskDetail({
    id: ID(1),
    title: "Session map",
    prompt: "Map how sessions are made.",
    workflow: "conversation",
    status: "completed",
    agent: { parentId: ID(0), name: "Session map", ordinal: 0 },
    parent: { id: ID(0), title: "How does sign-in work?" },
  });
  openTask(agent, [
    event("user.message", {
      text: "Also check the refresh path.",
      steer: true,
      from: { kind: "parent", taskId: ID(0) },
    }),
    event("agent.tool", {
      tool: "message_parent",
      toolCallId: "ask",
      phase: "started",
      summary: "Message the main chat",
    }),
    event("agent.tool", {
      tool: "message_parent",
      toolCallId: "ask",
      phase: "finished",
      durationMs: 3,
      isError: false,
    }),
    event("user.message", { text: "Thanks, that is enough." }),
  ]);
  const list = await activity();
  list.getByText("Also check the refresh path.");
  // The way back to the chat that started it, then its own name with its shape.
  const header = within(screen.getByRole("banner"));
  const back = header.getByRole("link", { name: "How does sign-in work?" });
  expect(back.getAttribute("href")).toBe(`/c/${ID(0)}`);
  const title = header.getByRole("heading", { name: "Session map" });
  expect(title.querySelector("[data-slot=agent-shape]")?.getAttribute("data-shape")).toBe("pebble");
  // Its brief and the later word are the main chat's. Only the last message is the person's.
  expect(screen.getAllByText("From the main chat")).toHaveLength(2);
  expect(screen.getAllByText("You")).toHaveLength(1);
  list.getByText("Messaged the main chat");
});

it("lists with a sub-agent's details its name, the chat that started it and its model", async () => {
  const user = userEvent.setup();
  openTask(
    taskDetail({
      id: ID(2),
      // Renamed since: the main chat still knows it by the name it was started with.
      title: "Tokens, second pass",
      prompt: "Audit how tokens are minted.",
      workflow: "conversation",
      status: "completed",
      model: "vendor:claude-haiku-5-5",
      effort: "low",
      agent: { parentId: ID(0), name: "Token audit", ordinal: 1 },
      parent: { id: ID(0), title: "How does sign-in work?" },
    }),
    [],
  );
  await user.click(await screen.findByRole("button", { name: "Chat details" }));
  const details = within(await screen.findByRole("dialog", { name: "Chat details" }));
  const facts = within(details.getByRole("region", { name: "Sub-agent" }));
  expect(
    facts
      .getAllByRole("term")
      .map((term) => [term.textContent, (term.nextElementSibling as HTMLElement).textContent]),
  ).toEqual([
    ["Name", "Token audit"],
    ["Started by", "How does sign-in work?"],
    ["Model", "Claude Haiku 5.5 · Light"],
  ]);
  // Its own shape beside its name, and the way back to the chat that started it.
  expect(
    facts.getByText("Name").parentElement!.querySelector("[data-slot=agent-shape]"),
  ).toHaveProperty("dataset.shape", "pick");
  expect(facts.getByRole("link", { name: "How does sign-in work?" }).getAttribute("href")).toBe(
    `/c/${ID(0)}`,
  );
});

it("offers no sub-agent details for an ordinary chat", async () => {
  openTask(taskDetail({ id: ID(0), title: "Hello", workflow: "conversation" }), []);
  await screen.findByRole("heading", { name: "Hello" });
  expect(screen.queryByRole("button", { name: "Chat details" })).toBeNull();
});

it("keeps each sub-agent at the end of the chat, with what it is doing, until it is done", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const row = taskDetail({
    id: ID(1),
    title: "Session map",
    status: "running",
    finishedAt: null,
    agent: { parentId: ID(0), name: "Session map", ordinal: 0 },
    activity: [
      event("agent.tool", { tool: "read_file", phase: "started", summary: "Read src/session.ts" }),
    ],
  });
  queryClient.setQueryData(["tasks", "all", "mine"], {
    pages: [{ tasks: [taskDetail({ id: ID(0) })], agents: [row] }],
    pageParams: [""],
  });
  const known = [
    { ...MAP, model: "neon-2" },
    // Not in the list, so what the chat last knew of it is all there is.
    { ...AUDIT, status: "queued" as const },
    { ...ref(4, "Old notes"), status: "completed" as const, archived: true as const },
  ];
  renderPage(
    <KnownAgents value={known}>
      <Timeline
        live
        items={[
          {
            kind: "agents",
            seq: 1,
            at,
            agents: [
              { seq: 1, name: "Session map", agent: MAP },
              { seq: 2, name: "Token audit", agent: AUDIT },
              { seq: 3, name: "Old notes", agent: ref(4, "Old notes") },
              { seq: 4, name: "Docs check" },
            ],
          },
        ]}
      />
      <WorkingAgents agents={known} />
    </KnownAgents>,
    { queryClient },
  );
  // An archived one has no chat to open, and one on its way has none yet.
  const started = within(screen.getByRole("list", { name: "Started sub-agents" }));
  expect(started.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Session map",
    "Token audit",
    "Old notes",
    "Docs check",
  ]);
  expect(started.getAllByRole("link")).toHaveLength(2);
  // What it is doing right now comes from its row in the list.
  const working = within(screen.getByRole("list", { name: "Working sub-agents" }));
  const lines = () => working.getAllByRole("link");
  expect(lines().map((line) => line.textContent)).toEqual([
    "Session mapReading session.ts",
    "Token auditWaiting to start",
  ]);
  // Only the one at work moves.
  expect(lines().map((line) => !!line.querySelector("[class*=animate-swell]"))).toEqual([
    true,
    false,
  ]);

  act(() =>
    applyTaskChange(queryClient, {
      kind: "upsert",
      task: { ...row, status: "completed", updatedAt: "2026-12-25", finishedAt: "2026-12-25" },
    }),
  );
  await waitFor(() =>
    expect(lines().map((line) => line.textContent)).toEqual(["Token auditWaiting to start"]),
  );
});

it("lets new sub-agents flow into the details one by one, and leaves those already there", async () => {
  const user = userEvent.setup();
  let more: ((event: EventDto) => void) | undefined;
  const stream: EventDto[] = [];
  openTask(taskDetail({ ...parent, status: "running", finishedAt: null, agents: [] }), spawn(MAP), {
    async *streamEvents() {
      for (;;) {
        while (stream.length) yield stream.shift()!;
        await new Promise<EventDto>((resolve) => (more = resolve));
      }
    },
  });
  await user.click(await screen.findByRole("button", { name: "Chat details" }));
  const details = within(await screen.findByRole("dialog", { name: "Chat details" }));
  const items = () =>
    within(details.getByRole("region", { name: "Sub-agents" })).getAllByRole("listitem");
  await waitFor(() => expect(items()).toHaveLength(1));
  expect(items()[0]!.className).not.toContain("animate-arrive");
  stream.push(...spawn(AUDIT), ...spawn(ref(3, "Login tests")));
  act(() => more!(stream[0]!));
  await waitFor(() => expect(items()).toHaveLength(3));
  const [first, second, third] = items();
  expect(first!.className).not.toContain("animate-arrive");
  for (const item of [second!, third!]) expect(item.className).toContain("animate-arrive");
  const delay = (item: HTMLElement) => parseFloat(item.style.animationDelay);
  expect(delay(third!)).toBeGreaterThan(delay(second!));
});

it("draws without the app around it, as in a changelog demo, and says when a start fell through", () => {
  const html = renderToStaticMarkup(
    <Timeline
      items={[
        {
          kind: "agents",
          seq: 1,
          at,
          agents: [
            { seq: 1, name: "Session map", agent: MAP },
            { seq: 2, name: "Docs check" },
          ],
        },
        { kind: "agentMessage", seq: 3, at, from: MAP, text: "Done." },
      ]}
    />,
  );
  expect(html).toContain(`href="/c/${ID(1)}"`);
  expect(html).toMatch(/Started.*Session map/);
  // The turn that asked for it is over.
  expect(html).toContain("Couldn’t start Docs check.");
  expect(html).toContain('aria-label="Session map asked"');
});

it("draws each sub-agent's shape in its own colour, out of a screen reader's way", () => {
  const shape = (ordinal: number) => renderToStaticMarkup(<AgentShape ordinal={ordinal} />);
  expect(shape(0)).toMatch(/^<svg aria-hidden="true"[^>]*data-shape="pebble"[^>]*text-chart-1/);
  expect(shape(1)).toMatch(/data-shape="pick"[^>]*text-chart-5/);
  expect(shape(9)).toBe(shape(1));
  const drawn = Array.from({ length: 8 }, (_, ordinal) => shape(ordinal));
  expect(new Set(drawn).size).toBe(8);
  // Each is a blob: one closed outline made of curves alone, inside its box.
  for (const svg of drawn) {
    const outline = /<path d="([^"]+)"/.exec(svg)![1]!;
    expect(outline).toMatch(/^M[\d. ]+(C[\d. ]+){8,}Z$/);
    for (const n of outline.match(/[\d.]+/g)!.map(Number)) {
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThanOrEqual(16);
    }
  }
});
