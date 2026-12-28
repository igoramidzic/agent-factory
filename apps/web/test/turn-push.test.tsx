// @vitest-environment jsdom
import { type AgentFactoryClient } from "@af/client/browser";
import type { EventDto, TaskChanges } from "@af/core/api-contract";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { threadEntries } from "../src/lib/thread";
import { buildTimeline, type TimelineItem } from "../src/lib/timeline";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const task = taskDetail({ status: "completed", workflow: "conversation", turns: 1, tla: "DEV" });
const [push, revision] = [crypto.randomUUID(), crypto.randomUUID()];
const event = (seq: number, type: EventDto["type"], payload: EventDto["payload"]): EventDto => ({
  seq,
  type,
  payload,
  taskId: task.id,
  createdAt: new Date(Date.parse("2026-12-26T10:00:00Z") + seq * 1000).toISOString(),
});
const receipt = (phase: string) => ({
  id: push,
  actor: "me",
  revision,
  phase,
  operation: "commit",
  branch: "topic",
  target: "main",
  repository: "app",
  pushed: phase === "published",
  answer: "answer-1",
  ...(phase === "published" && { link: { number: 26, url: "https://host.test/pull/26" } }),
});
const step = (seq: number, phase: "started" | "finished", isError = false) =>
  event(seq, "agent.tool", {
    role: "author",
    messageId: "answer-1",
    tool: "offer_publication",
    toolCallId: "p",
    phase,
    summary: "commit",
    ...(phase === "finished" && { durationMs: 900, isError }),
  });
const asked = event(1, "user.message", { text: "Fix it and push" });
const pushing = [
  asked,
  step(2, "started"),
  event(3, "publication", receipt("preparing")),
  event(4, "publication", receipt("pushing")),
];
const steer = event(5, "user.message", { text: "Is it tested?", steer: true });
const published = [event(6, "publication", receipt("published")), step(7, "finished")];
const answer = event(9, "task.completed", {
  turn: 1,
  messageId: "answer-1",
  summary: "Renamed it and pushed that.\n\nI’d reply to sam’s comment:\n\n> Renamed.",
  proposalOffer: { label: "Send now", message: "Send the reply." },
  usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
});

afterEach(() => vi.unstubAllGlobals());
function open(events: EventDto[], client: Partial<AgentFactoryClient>) {
  vi.stubGlobal("scrollTo", vi.fn());
  let arrive = (_: EventDto) => {};
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${task.id}`,
    client: {
      getTask: async () => task,
      listEvents: async () => ({ events }),
      async *streamEvents() {
        while (true) yield await new Promise<EventDto>((resolve) => (arrive = resolve));
      },
      ...client,
    },
  });
  return { arrive: (next: EventDto) => act(async () => arrive(next)) };
}
const follows = (first: Element, second: Element) =>
  !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

it("shows the link and the buttons below everything the agent said", async () => {
  open([...pushing, ...published, answer], {});
  const quote = await screen.findByText("Renamed.");
  const [link, send] = [
    screen.getByRole("link", { name: "PR #26" }),
    screen.getByRole("button", { name: "Send now" }),
  ];
  // The reply is a part of the one message, which is copied as a whole.
  const message = screen.getByText("Renamed it and pushed that.").closest("li")!;
  expect(message.contains(quote)).toBe(true);
  const copy = [...message.querySelectorAll("[title='Copy message']")];
  expect(copy).toHaveLength(1);
  expect(follows(quote, copy[0]!)).toBe(true);
  expect(message.contains(link)).toBe(false);
  expect(follows(copy[0]!, link)).toBe(true);
  expect(follows(link, send)).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: /Worked for/ }));
  await screen.findByText("Pushed the commit");
});

it("brings in the link and the buttons once the message has been typed out", async () => {
  let status: "running" | "completed" = "running";
  const { arrive } = open([...pushing, ...published], {
    getTask: async () => ({ ...task, status }),
  });
  await screen.findByRole("button", { name: "Thinking" });
  // What stands on the page each time it changes: words still fading in, or what ends the turn.
  const seen: string[] = [];
  const observer = new MutationObserver(() => {
    const end = [
      screen.queryByRole("link", { name: "PR #26" }) && "link",
      screen.queryByRole("button", { name: "Send now" }) && "buttons",
    ].filter(Boolean);
    const typing = document.querySelector("[class*=animate-word]") && "typing";
    const now = [typing, ...end].filter(Boolean).join() || "nothing";
    if (now !== seen.at(-1)) seen.push(now);
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true });
  status = "completed";
  await arrive(answer);
  await screen.findByRole("button", { name: "Send now" }, { timeout: 4000 });
  await waitFor(() => expect(seen.at(-1)).toBe("link,buttons"), { timeout: 4000 });
  observer.disconnect();
  expect(seen).toEqual(["nothing", "typing", "link,buttons"]);
});

it("shows a push as one step while the agent works, and still takes messages", async () => {
  const publication = { ...receipt("pushing"), taskId: task.id, createdAt: "", updatedAt: "" };
  const changes = {
    baseBranch: "main",
    baseSha: "a".repeat(40),
    branch: null,
    files: [],
    draft: {
      id: task.id,
      publishable: true,
      headSha: null,
      history: [],
      checks: [],
      latest: [],
      base: { provider: "github", ref: "main", sha: "a".repeat(40) },
      partial: null,
      publication,
    },
  } as unknown as TaskChanges;
  // The server answers a message with the chat as it is then, which is still at work.
  const working = { ...task, status: "queued" as const };
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>().mockResolvedValue(working);
  const { arrive } = open(pushing, {
    getTask: async () => working,
    taskChanges: async () => changes,
    taskChangesSummary: async () => changes,
    sendMessage,
  });
  await screen.findByText("Pushing the commit");
  // Said once, as what the agent does now, and nothing asks to be confirmed or retried.
  expect(screen.queryByText("Pushing commit…")).toBeNull();
  expect(screen.queryByRole("group", { name: "Publish" })).toBeNull();
  await userEvent.type(
    screen.getByRole("textbox", { name: "Message the agents" }),
    "Is it tested?{Enter}",
  );
  await waitFor(() => expect(sendMessage.mock.lastCall?.[1].text).toBe("Is it tested?"));
  for (const next of [steer, ...published]) await arrive(next);
  await screen.findByText("Pushed the commit");
  expect(screen.queryByRole("link", { name: "PR #26" })).toBeNull();
});

const kinds = (items: TimelineItem[], live = false) =>
  threadEntries(items, live).entries.map((entry) => entry.kind);

it("keeps one entry for a push, whatever happens around it", () => {
  const all = [...pushing, steer, ...published];
  expect(kinds(buildTimeline(all), true)).not.toContain("publication");
  // The answer has started and its turn is about to end.
  const text = "It is renamed, and the tests pass. ".repeat(6);
  const saying = [...all, event(8, "agent.message", { messageId: "answer-1", text })];
  expect(kinds(buildTimeline(saying), true).slice(-2)).toEqual(["message", "publication"]);
  expect(kinds(buildTimeline([...all, answer])).slice(-2)).toEqual(["message", "publication"]);
  // Checked again long after the answer, it stays where it was.
  const later = [event(20, "user.message", { text: "Thanks" })];
  const items = buildTimeline([
    ...all,
    answer,
    ...later,
    event(21, "publication", receipt("ready")),
  ]);
  expect(kinds(items).slice(-3)).toEqual(["message", "publication", "user"]);
  // A turn that was stopped has no answer to put it under.
  const stopped = buildTimeline([
    ...pushing,
    event(6, "publication", receipt("stopped")),
    step(7, "finished", true),
    event(8, "task.cancelled", { reason: "cancelled by request" }),
  ]);
  expect(kinds(stopped).filter((kind) => kind === "publication")).toHaveLength(1);
});
