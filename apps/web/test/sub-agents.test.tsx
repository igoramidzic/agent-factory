// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { EventDto, TaskDetailDto } from "@af/core/api-contract";
import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { useLocation } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { AgentShape } from "../src/components/agent-shape";
import { AgentsSection, KnownAgents } from "../src/components/agents";
import { AgentsPanel } from "../src/components/agents-panel";
import { Timeline } from "../src/components/timeline";
import { AGENT_SHAPES, agentShape } from "../src/lib/agents";
import { applyTaskChange } from "../src/lib/task-updates";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const at = "2026-12-24T12:00:00.000Z";
const ref = (n: number, name: string) => ({ taskId: ID(n), name, ordinal: n - 1 });
const MAP = ref(1, "Session map");
const AUDIT = ref(2, "Token audit");
/** The shape a sub-agent of the chat `ID(0)` wears, wherever it is shown. */
const shapeOf = ({ ordinal }: { ordinal: number }) => agentShape(ID(0), ordinal);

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

/** The sub-agents' own chats, which the panel beside the main chat reads. */
const others = new Map<string, { task: TaskDetailDto; events: EventDto[] }>();

/** Where the page is, as its address says it. */
function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="Address">{pathname + search}</output>;
}
const address = () => screen.getByRole("status", { name: "Address" }).textContent;

function openTask(
  task: TaskDetailDto,
  events: EventDto[],
  client: Partial<AgentFactoryClient> = {},
  search = "",
) {
  vi.stubGlobal("scrollTo", vi.fn());
  return renderPage(
    <>
      <TaskPage />
      <Address />
    </>,
    {
      path: "/c/:id",
      route: `/c/${task.id}${search}`,
      client: {
        getTask: async (id) => others.get(id)?.task ?? task,
        listEvents: async (id) => ({ events: others.get(id)?.events ?? events }),
        async *streamEvents() {
          yield* [];
        },
        ...client,
      },
    },
  );
}

const activity = async () => within(await screen.findByRole("list", { name: "Activity" }));

const SESSIONS = "1. **Sessions.** They last 30 days.\n2. **Renewal.** On every visit.";
const TOKENS = "**Tokens** are minted in `mintToken` after the session check.";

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

const mapChat = taskDetail({
  id: ID(1),
  title: "Session map",
  prompt: "Map how sessions are made.",
  workflow: "conversation",
  status: "completed",
  model: "neon-2",
  effort: "low",
  agent: { parentId: ID(0), name: "Session map", ordinal: 0 },
  parent: { id: ID(0), title: "How does sign-in work?" },
});
const mapEvents = (): EventDto[] => [
  { ...event("agent.message", { messageId: "a", role: "author", text: SESSIONS }), taskId: ID(1) },
];
afterEach(() => others.clear());

const panel = () => within(screen.getByRole("region", { name: "Side panel" }));
const openTabs = () =>
  within(screen.getByRole("tablist", { name: "Open tools" }))
    .getAllByRole("tab")
    .map((tab) => [tab.textContent, tab.getAttribute("aria-selected")]);
const marks = (within: Element) =>
  [...within.querySelectorAll("[data-slot=agent-shape]")].map((mark) => [
    mark.getAttribute("data-shape"),
    mark.matches("[class*=animate-ebb]"),
  ]);

it("says in one line which sub-agents a chat started and how each one ended", async () => {
  openTask(parent, parentEvents());
  const list = await activity();
  // The reads that came first are summed up in one line, and the start is not among them.
  list.getByRole("button", { name: /Worked for/ });
  // Its chat was renamed since: the line uses the name it has now.
  const line = list.getByRole("button", { name: "Session map finished, Audit of tokens failed" });
  expect(marks(line)).toEqual([
    [shapeOf(MAP), false],
    [shapeOf(AUDIT), false],
  ]);
  expect(within(line).getByText("Audit of tokens failed").className).toContain("text-negative");
  expect(within(line).getByText("Session map finished").className).not.toContain("text-negative");
  // One that could not be started is a line under them, without the advice meant for the agent.
  const refused = list.getByText("Couldn’t start Login tests.").parentElement!;
  expect(refused.textContent).toContain("This chat already has 2 sub-agents working.");
  expect(refused.textContent).not.toContain("ask again");
  expect(line.textContent).not.toContain("Login tests");
  // That line is where their end is told: the reports add no lines of their own, and nothing
  // a sub-agent wrote is repeated.
  expect(list.getAllByRole("button", { name: /finished|failed/ })).toHaveLength(1);
  list.getByRole("button", { name: "Session map asked a question" });
  for (const text of [/They last 30 days/, /minted in/, /Which branch/])
    expect(screen.queryByText(text)).toBeNull();
  // No line leads away from the chat, and only its opening request is the person's own.
  expect(list.queryByRole("link", { name: /Session map|Audit of tokens/ })).toBeNull();
  expect(screen.getAllByText("You")).toHaveLength(1);
});

it("opens the sub-agents beside the chat from that line, each with the start of its report", async () => {
  const user = userEvent.setup();
  openTask(parent, parentEvents());
  const list = await activity();
  await user.click(
    list.getByRole("button", { name: "Session map finished, Audit of tokens failed" }),
  );
  expect(openTabs()).toEqual([["Sub-agents", "true"]]);
  const done = within(panel().getByRole("region", { name: "Done · 1" }));
  const failed = within(panel().getByRole("region", { name: "Failed · 1" }));
  // What each one reported, as one plain line. The one put away is not listed.
  const map = done.getByRole("button", { name: /^Session map/ });
  expect(map.textContent).toContain("Sessions. They last 30 days. Renewal. On every visit.");
  expect(marks(map)).toEqual([[shapeOf(MAP), false]]);
  const audit = failed.getByText("Tokens are minted in mintToken after the session check.");
  expect(audit.className).toContain("text-negative");
  expect(panel().getAllByRole("listitem")).toHaveLength(2);
  expect(panel().queryByText("Old notes")).toBeNull();
});

it("shows one sub-agent's chat to read, with no way to write in it", async () => {
  const user = userEvent.setup();
  others.set(ID(1), { task: mapChat, events: mapEvents() });
  const sendMessage = vi.fn();
  openTask(parent, parentEvents(), { sendMessage });
  // A line about one sub-agent opens that one.
  await user.click(
    (await activity()).getByRole("button", { name: "Session map asked a question" }),
  );
  const chat = within(await panel().findByRole("region", { name: "Session map, read-only" }));
  // Its brief came from the main chat, then what it answered.
  chat.getByText("From the main chat");
  chat.getByText("Map how sessions are made.");
  await chat.findByText("They last 30 days.", { exact: false });
  panel().getByRole("heading", { name: "Session map" });
  panel().getByText("Neon 2 · Light");
  expect(panel().queryByRole("textbox")).toBeNull();
  // It is done, so there is nothing to stop.
  expect(panel().queryByRole("button", { name: "Stop" })).toBeNull();
  // Back to all of them.
  await user.click(panel().getByRole("button", { name: "All sub-agents" }));
  panel().getByRole("region", { name: "Done · 1" });
  await user.click(panel().getByRole("button", { name: /^Audit of tokens/ }));
  await panel().findByRole("region", { name: "Audit of tokens, read-only" });
  expect(sendMessage).not.toHaveBeenCalled();
});

it("opens the sub-agent its address names beside the chat, and names none once they are put away", async () => {
  const user = userEvent.setup();
  others.set(ID(1), { task: mapChat, events: mapEvents() });
  // Where the sidebar leads for a sub-agent: the chat that started it, naming it.
  openTask(parent, parentEvents(), {}, `?agent=${ID(1)}`);
  const side = await screen.findByRole("region", { name: "Side panel" });
  // The chat arrives with it: it is simply there. Only what opens or closes later slides.
  expect(side.closest("[data-still]")).not.toBeNull();
  await waitFor(() => expect(side.closest("[data-still]")).toBeNull());
  await panel().findByRole("region", { name: "Session map, read-only" });
  expect(openTabs()).toEqual([["Sub-agents", "true"]]);
  // The main chat is open as ever, to write in.
  screen.getByRole("textbox", { name: "Message the agents" });
  // Choosing another, or all of them, is kept in the address.
  await user.click(panel().getByRole("button", { name: "All sub-agents" }));
  expect(address()).toBe(`/c/${ID(0)}`);
  await user.click(panel().getByRole("button", { name: /^Audit of tokens/ }));
  expect(address()).toBe(`/c/${ID(0)}?agent=${ID(2)}`);
  await panel().findByRole("region", { name: "Audit of tokens, read-only" });
  await user.click(screen.getByRole("button", { name: "Hide panel" }));
  await waitFor(() => expect(address()).toBe(`/c/${ID(0)}`));
  expect(screen.queryByRole("region", { name: "Audit of tokens, read-only" })).toBeNull();
});

it("lists the sub-agents where the address names one the chat does not have", async () => {
  openTask(parent, parentEvents(), {}, `?agent=${ID(7)}`);
  await screen.findByRole("region", { name: "Side panel" });
  await panel().findByRole("region", { name: "Done · 1" });
});

it("keeps a working sub-agent where it was started, with later messages after it", async () => {
  const user = userEvent.setup();
  const sendMessage = vi.fn(async () => working);
  const working = taskDetail({
    ...parent,
    agents: [
      { ...MAP, title: "Session map", status: "running" },
      { ...AUDIT, title: "Audit of tokens", status: "completed" },
    ],
  });
  openTask(
    working,
    [
      // Everything up to the chat's first answer, then a new request.
      ...parentEvents().slice(0, 10),
      event("user.message", { text: "And how does sign-out work?" }),
    ],
    { sendMessage },
  );
  const list = await activity();
  // Those that are through come first. Only the one at work moves.
  const line = list.getByRole("button", {
    name: "Audit of tokens finished, Session map started working",
  });
  expect(marks(line)).toEqual([
    [shapeOf(MAP), true],
    [shapeOf(AUDIT), false],
  ]);
  const next = list.getByText("And how does sign-out work?");
  expect(line.compareDocumentPosition(next)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  // It is said once: nothing is held at the end of the chat.
  expect(screen.getAllByText(/Session map/)).toHaveLength(1);
  // Its work does not hold up the chat that started it.
  await user.type(screen.getByRole("textbox", { name: "Message the agents" }), "One more{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
});

it("counts a chat's sub-agents in one line of its details, which opens them beside it", async () => {
  const user = userEvent.setup();
  openTask(parent, parentEvents());
  await user.click(await screen.findByRole("button", { name: "Chat details" }));
  const details = within(await screen.findByRole("dialog", { name: "Chat details" }));
  const listed = within(details.getByRole("region", { name: "Sub-agents" }));
  // The archived one is left out.
  const line = listed.getByRole("button", { name: "1 done, 1 failed" });
  expect(line.title).toBe("Show sub-agents");
  expect(marks(line)).toEqual([
    [shapeOf(MAP), false],
    [shapeOf(AUDIT), false],
  ]);
  expect(listed.queryByRole("link")).toBeNull();
  await user.click(line);
  expect(openTabs()).toEqual([["Sub-agents", "true"]]);
  expect(panel().getAllByRole("listitem")).toHaveLength(2);
});

it("counts one that waits for an answer as still at work, without moving its mark", async () => {
  const user = userEvent.setup();
  openTask(
    taskDetail({
      ...parent,
      agents: [
        { ...MAP, title: "Session map", status: "running" },
        { ...AUDIT, title: "Audit of tokens", status: "awaiting_input" },
      ],
    }),
    parentEvents().slice(0, 10),
  );
  await user.click(await screen.findByRole("button", { name: "Chat details" }));
  const details = within(await screen.findByRole("dialog", { name: "Chat details" }));
  const line = within(details.getByRole("region", { name: "Sub-agents" })).getByRole("button");
  expect(line.textContent).toBe("2 working");
  expect(marks(line)).toEqual([
    [shapeOf(MAP), true],
    [shapeOf(AUDIT), false],
  ]);
  // In the list, the one held up says so.
  await user.click(line);
  const working = within(panel().getByRole("region", { name: "Working · 2" }));
  working.getByText("Waiting for an answer");
});

it("offers the sub-agents among a chat's tools, and only where it has some", async () => {
  const user = userEvent.setup();
  const view = openTask(parent, parentEvents());
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  await user.click(
    within(screen.getByRole("list", { name: "Tools" })).getByRole("button", { name: "Sub-agents" }),
  );
  panel().getByRole("region", { name: "Done · 1" });
  view.unmount();
  sessionStorage.clear();
  openTask(taskDetail({ id: ID(0), title: "Hello", workflow: "conversation" }), []);
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  const tools = within(screen.getByRole("list", { name: "Tools" }));
  expect(tools.queryByRole("button", { name: "Sub-agents" })).toBeNull();
});

it("only counts the sub-agents where there is nowhere to show them", () => {
  const agents = [
    { ...MAP, status: "completed" as const },
    { ...AUDIT, status: "cancelled" as const },
    ...Array.from({ length: 6 }, (_, n) => ref(n + 3, "More " + n)),
  ];
  renderPage(
    <KnownAgents value={agents}>
      <AgentsSection agents={agents} />
    </KnownAgents>,
  );
  const listed = within(screen.getByRole("region", { name: "Sub-agents" }));
  // Nothing is known yet of those only just started, so they count as at work.
  listed.getByText("6 working, 1 done, 1 stopped");
  expect(listed.queryByRole("button")).toBeNull();
  // Six marks are drawn, and the rest are counted.
  expect(marks(listed.getByText("+2").parentElement!)).toHaveLength(6);
});

it("shows a sub-agent's own chat to read: who started it, what that chat wrote, and no way to answer", async () => {
  const user = userEvent.setup();
  const sendMessage = vi.fn();
  const cancel = vi.fn(async () => ({ ...mapChat, status: "cancelled" as const }));
  const running = { ...mapChat, status: "running" as const, finishedAt: null };
  openTask(
    running,
    [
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
      // From before sub-agents stopped taking the person's messages.
      event("user.message", { text: "Thanks, that is enough." }),
    ],
    { sendMessage, cancel },
  );
  const list = await activity();
  list.getByText("Also check the refresh path.");
  // The way back to the chat that started it, then its own name with its shape.
  const header = within(screen.getByRole("banner"));
  const back = header.getByRole("link", { name: "How does sign-in work?" });
  expect(back.getAttribute("href")).toBe(`/c/${ID(0)}`);
  const title = header.getByRole("heading", { name: "Session map" });
  expect(title.querySelector("[data-slot=agent-shape]")?.getAttribute("data-shape")).toBe(
    shapeOf(MAP),
  );
  // Its brief and the later word are the main chat's. Only the last message is the person's.
  expect(screen.getAllByText("From the main chat")).toHaveLength(2);
  expect(screen.getAllByText("You")).toHaveLength(1);
  list.getByText("Messaged the main chat");
  // Nothing to write in, and no side chat about it: word for it goes through the main chat.
  expect(screen.queryByRole("textbox")).toBeNull();
  screen.getByText("Sub-agents take messages only from the chat that started them.");
  expect(screen.getByRole("link", { name: "Open the main chat" }).getAttribute("href")).toBe(
    `/c/${ID(0)}`,
  );
  // It can still be stopped while it works.
  await user.click(screen.getByRole("button", { name: "Stop sub-agent" }));
  await waitFor(() => expect(cancel).toHaveBeenCalledWith(ID(1)));
  expect(sendMessage).not.toHaveBeenCalled();
});

it("offers nothing to stop in a finished sub-agent's chat", async () => {
  openTask(mapChat, mapEvents());
  await screen.findByText("Sub-agents take messages only from the chat that started them.");
  expect(screen.queryByRole("button", { name: "Stop sub-agent" })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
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
  ).toHaveProperty("dataset.shape", shapeOf(AUDIT));
  expect(facts.getByRole("link", { name: "How does sign-in work?" }).getAttribute("href")).toBe(
    `/c/${ID(0)}`,
  );
});

it("offers no sub-agent details for an ordinary chat", async () => {
  openTask(taskDetail({ id: ID(0), title: "Hello", workflow: "conversation" }), []);
  await screen.findByRole("heading", { name: "Hello" });
  expect(screen.queryByRole("button", { name: "Chat details" })).toBeNull();
});

/** A list of chats that holds one working sub-agent's row. */
function listWith(row: TaskDetailDto) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  queryClient.setQueryData(["tasks", "all", "mine"], {
    pages: [{ tasks: [taskDetail({ id: ID(0) })], agents: [row] }],
    pageParams: [""],
  });
  return queryClient;
}
const mapRow = taskDetail({
  id: ID(1),
  title: "Session map",
  status: "running",
  finishedAt: null,
  agent: { parentId: ID(0), name: "Session map", ordinal: 0 },
  activity: [
    event("agent.tool", { tool: "read_file", phase: "started", summary: "Read src/session.ts" }),
  ],
});

it("brings the line up to date as its sub-agents finish", async () => {
  const queryClient = listWith(mapRow);
  const known = [
    { ...MAP, model: "neon-2" },
    // Not in the list, so what the chat last knew of it is all there is.
    { ...AUDIT, status: "queued" as const },
    { ...ref(4, "Old notes"), status: "completed" as const, archived: true as const },
  ];
  const { container } = renderPage(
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
    </KnownAgents>,
    { queryClient },
  );
  const line = () => container.querySelector<HTMLElement>("[data-slot=agents-line]")!;
  // How one is doing right now comes from its row in the list. One still on its way has no
  // mark yet.
  expect(line().textContent).toBe(
    "Old notes finished, Session map and Token audit started working, Docs check starting",
  );
  expect(line().title).toBe(line().textContent);
  const moving = () => marks(container).map(([, moves]) => moves);
  expect(moving()).toEqual([true, false, false]);
  // With nowhere to show them, the line is only read.
  expect(screen.queryByRole("button")).toBeNull();

  act(() =>
    applyTaskChange(queryClient, {
      kind: "upsert",
      task: { ...mapRow, status: "completed", updatedAt: "2026-12-25", finishedAt: "2026-12-25" },
    }),
  );
  await waitFor(() =>
    expect(line().textContent).toBe(
      "Session map and Old notes finished, Token audit started working, Docs check starting",
    ),
  );
  expect(moving()).toEqual([false, false, false]);
});

it("lists sub-agents by how far along they are, and stops one from its chat", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("scrollTo", vi.fn());
  const cancel = vi.fn(async () => ({ ...mapRow, status: "cancelled" as const }));
  const onSelect = vi.fn();
  const agents = [
    MAP,
    { ...AUDIT, status: "queued" as const },
    { ...ref(3, "Login tests"), status: "cancelled" as const },
    // Only just started: nothing is known of it yet.
    ref(5, "Docs check"),
  ];
  const client: Partial<AgentFactoryClient> = {
    getTask: async () => mapRow,
    listEvents: async () => {
      throw new Error("The history is out of reach.");
    },
    async *streamEvents() {
      yield* [];
    },
    cancel,
  };
  const show = (selected?: string) => (
    <AgentsPanel
      chatId={ID(0)}
      agents={agents}
      news={new Map([[ID(3), { at, report: "Left **early**." }]])}
      selected={selected}
      onSelect={onSelect}
    />
  );
  const queryClient = listWith(mapRow);
  const view = renderPage(show(), { queryClient, client });
  const working = within(screen.getByRole("region", { name: "Working · 3" }));
  expect(working.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    expect.stringMatching(/^Session map.*Reading session\.ts$/),
    "Token auditWaiting to start",
    "Docs checkStarted",
  ]);
  const stopped = within(screen.getByRole("region", { name: "Stopped · 1" }));
  stopped.getByText("Left early.");
  await user.click(working.getByRole("button", { name: /^Session map/ }));
  expect(onSelect).toHaveBeenCalledWith(ID(1));

  // Its chat, while it works: it can be stopped, and a history that cannot be read says so.
  view.unmount();
  renderPage(show(ID(1)), { queryClient, client });
  screen.getByRole("region", { name: "Session map, read-only" });
  expect((await screen.findByRole("alert")).textContent).toContain("The history is out of reach.");
  expect(screen.queryByRole("textbox")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(cancel).toHaveBeenCalledWith(ID(1)));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
  await user.click(screen.getByRole("button", { name: "All sub-agents" }));
  expect(onSelect).toHaveBeenLastCalledWith(undefined);
});

it("says so where a chat has no sub-agents left to list", () => {
  renderPage(
    <AgentsPanel chatId={ID(0)} agents={[]} news={new Map()} selected={ID(1)} onSelect={vi.fn()} />,
  );
  screen.getByText("This chat has started no sub-agents.");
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
        { kind: "agentMessage", seq: 3, at, from: MAP, text: "Which branch?" },
        { kind: "agentMessage", seq: 4, at, from: MAP, text: "Six in all.", note: true },
        {
          kind: "agentMessage",
          seq: 5,
          at,
          from: MAP,
          text: "Done.",
          report: { outcome: "completed", turn: 1 },
        },
      ]}
    />,
  );
  // Nothing is known of it beyond that it was started, and there is nowhere to open it.
  expect(html).toContain(">Session map started<");
  expect(html).not.toContain("<button");
  expect(html).not.toContain('href="/c/');
  // The turn that asked for it is over.
  expect(html).toContain("Couldn’t start Docs check.");
  expect(html).toContain("asked a question");
  expect(html).toContain("sent a message");
  // Its report adds no line, and none of what it wrote is repeated.
  expect(html).not.toMatch(/finished|Done\.|Which branch|Six in all/);
});

it("draws each sub-agent's mark in the one colour, out of a screen reader's way", () => {
  const shape = (ordinal: number, working = false) =>
    renderToStaticMarkup(<AgentShape chatId={ID(0)} ordinal={ordinal} working={working} />);
  const drawn = AGENT_SHAPES.map((_, ordinal) => shape(ordinal));
  expect(new Set(drawn).size).toBe(AGENT_SHAPES.length);
  for (const svg of drawn) {
    expect(svg).toMatch(/^<svg aria-hidden="true"[^>]*text-agent/);
    // Each is a pattern in two tones, inside its box, and still until its sub-agent works.
    expect(svg).toContain('viewBox="0 0 16 16"');
    expect(svg).toContain('opacity="0.4"');
    expect(svg).not.toContain("animate-ebb");
    const parts = svg.match(/<(circle|rect|path)\b/g) ?? [];
    expect(parts.length).toBeGreaterThan(1);
    for (const [, x, y, r] of svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g))
      for (const centre of [Number(x), Number(y)]) {
        expect(centre - Number(r)).toBeGreaterThanOrEqual(0);
        expect(centre + Number(r)).toBeLessThanOrEqual(16);
      }
  }
  expect(shape(0, true)).toContain("animate-ebb");
});
