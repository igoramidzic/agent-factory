// @vitest-environment jsdom
import type { AgentFactoryClient, Dictation, DictationHandlers } from "@af/client/browser";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { beforeEach, expect, it, vi, type Mock } from "vitest";
import { ComposerDock } from "../src/components/composer-dock";
import { Waveform } from "../src/components/dictation";
import { TaskComposer } from "../src/components/task-composer";
import { openMicrophone, playTone } from "../src/lib/microphone";
import { TaskPage } from "../src/pages/task";
import { draftKey } from "../src/lib/drafts";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

vi.mock(import("../src/lib/microphone"), async (load) => ({
  ...(await load()),
  openMicrophone: vi.fn(),
  playTone: vi.fn(),
}));

/** The latest dictation: what the page told it, and a way to answer. */
let line: DictationHandlers & {
  files: unknown;
  send: Mock<Dictation["send"]>;
  stop: Mock<Dictation["stop"]>;
  cancel: Mock<Dictation["cancel"]>;
};
let microphone: {
  hear: (level?: number) => void;
  lose: () => void;
  close: ReturnType<typeof vi.fn>;
};
const dictate = vi.fn<AgentFactoryClient["dictate"]>((handlers, files) => {
  line = { ...handlers, files, send: vi.fn(), stop: vi.fn(), cancel: vi.fn() };
  return line;
});

beforeEach(() => {
  vi.stubGlobal(
    "AudioContext",
    class {
      close = async () => undefined;
    },
  );
  vi.stubGlobal("scrollTo", vi.fn());
  HTMLCanvasElement.prototype.getContext = () => null;
  dictate.mockClear();
  vi.mocked(playTone).mockClear();
  vi.mocked(openMicrophone).mockImplementation(async (_audio, _rate, onAudio, onLost) => {
    const close = vi.fn();
    microphone = { hear: (level = 0.5) => onAudio(new Uint8Array(2), level), lose: onLost, close };
    // The end of the last word is passed on before it closes.
    return {
      close,
      finish: async () => {
        onAudio(new Uint8Array([9, 9]), 0.5);
        close();
      },
    };
  });
});

const tones = () => vi.mocked(playTone).mock.calls.map(([, tone]) => tone);
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const catalog = (transcription = true) => ({
  tlas: [
    {
      key: "FIN",
      name: "Finance",
      description: "",
      repos: [{ name: "ledger", slug: "team/ledger", description: "", aliases: [] }],
    },
  ],
  conversationsAvailable: true,
  chatWorkspace: true,
  workspaceEnvironments: true,
  projects: true,
  autoSelectAvailable: true as const,
  chatModes: true,
  executionAvailable: true,
  editingAvailable: true,
  ...(transcription && { transcription: { sampleRate: 24_000 } }),
});
function Destination() {
  return <h1>{useLocation().pathname}</h1>;
}
function newChat(draft: object = {}, transcription = true) {
  localStorage.setItem(draftKey("", "me"), JSON.stringify({ text: "", repo: null, ...draft }));
  const createConversation = vi.fn(async () =>
    taskDetail({ id: "chat", workflow: "conversation" }),
  );
  renderPage(
    <ComposerDock>
      <Routes>
        <Route path="/" element={<TaskComposer />} />
        <Route path="/c/:id" element={<Destination />} />
      </Routes>
    </ComposerDock>,
    {
      path: "*",
      client: {
        catalog: async () => catalog(transcription),
        projects: async () => [],
        createConversation,
        dictate,
      },
    },
  );
  return { createConversation, user: userEvent.setup() };
}
const message = () => screen.getByLabelText("Message");
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
/** Starts dictating and waits until the page listens. */
async function speak(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Dictate" }));
  await screen.findByText(/^Listening\. /);
}
/** What can still change. */
const italic = () => message().querySelector("[data-dictated]")?.textContent;

it("keeps the microphone beside the send button, with or without a message", async () => {
  const { user } = newChat();
  const before = await screen.findByRole("button", { name: "Dictate" });
  expect(before.nextElementSibling).toBe(button("Send message"));
  await user.type(box(), "Hello");
  expect(button("Dictate").nextElementSibling).toBe(button("Send message"));
});

it("offers no microphone on a service without transcription", async () => {
  const { user } = newChat({}, false);
  await user.type(box(), "Hello");
  await waitFor(() => expect(button("Send message").disabled).toBe(false));
  expect(screen.queryByRole("button", { name: "Dictate" })).toBeNull();
});

it("shows words in italics as they come, and makes them part of the message on stop", async () => {
  const { user, createConversation } = newChat({ text: "First." });
  await speak(user);
  expect(tones()).toEqual(["start"]);
  act(() => microphone.hear());
  expect(line.send).toHaveBeenCalledOnce();
  act(() => line.onText("add a tuggle"));
  act(() => line.onText("Add a toggle"));
  expect(message().textContent).toContain("First. Add a toggle");
  expect(italic()).toBe(" Add a toggle");

  await user.click(button("Stop dictation"));
  expect(tones()).toEqual(["start", "stop"]);
  await waitFor(() => expect(line.stop).toHaveBeenCalledOnce());
  // The last of the recording went out first.
  expect(line.send.mock.lastCall?.[0]).toEqual(new Uint8Array([9, 9]));
  expect(button("Finishing dictation").disabled).toBe(true);
  act(() => line.onDone("Add a toggle, please."));
  expect(box().value).toBe("First. Add a toggle, please.");
  expect(document.activeElement).toBe(box());
  expect(box().selectionStart).toBe(box().value.length);
  expect(microphone.close).toHaveBeenCalled();
  expect(createConversation).not.toHaveBeenCalled();
});

it("puts the words where the caret is", async () => {
  const { user } = newChat({ text: "Before after" });
  await screen.findByRole("button", { name: "Dictate" });
  box().setSelectionRange(6, 6);
  await speak(user);
  act(() => line.onText("the middle"));
  expect(italic()).toBe(" the middle");
  await user.keyboard("{Escape}");
  act(() => line.onDone("the middle"));
  expect(box().value).toBe("Before the middle after");
  expect(box().selectionStart).toBe("Before the middle".length);
});

it.each(["the button", "Enter"])("sends with %s only once the last words are in", async (way) => {
  const { user, createConversation } = newChat();
  await speak(user);
  act(() => line.onText("What is two plus"));
  await (way === "Enter" ? user.keyboard("{Enter}") : user.click(button("Send message")));
  // What was said right before is still on its way.
  await waitFor(() => expect(line.stop).toHaveBeenCalledOnce());
  expect(tones()).toEqual(["start", "stop"]);
  expect(button("Send message").disabled).toBe(true);
  await user.keyboard("{Enter}x");
  expect(createConversation).not.toHaveBeenCalled();
  act(() => line.onText("What is two plus two"));
  act(() => line.onDone("What is two plus two?"));
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(createConversation).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ prompt: "What is two plus two?" }),
  );
});

it("can be sent before any word is back, and after stop", async () => {
  const { user, createConversation } = newChat();
  await speak(user);
  expect(button("Send message").disabled).toBe(false);
  await user.click(button("Stop dictation"));
  await user.click(button("Send message"));
  act(() => line.onDone("Yes."));
  await screen.findByRole("heading", { name: "/c/chat" });
  expect(createConversation).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ prompt: "Yes." }),
  );
});

it("keeps the message here when Escape follows Send", async () => {
  const { user, createConversation } = newChat();
  await speak(user);
  act(() => line.onText("Not yet"));
  await user.keyboard("{Enter}{Escape}");
  act(() => line.onDone("Not yet."));
  expect(box().value).toBe("Not yet.");
  expect(createConversation).not.toHaveBeenCalled();
});

it.each<[string, () => void, string, RegExp]>([
  ["arrive too late", () => line.onDone("Delete the", "late"), "Delete the", /too long to arrive/],
  ["are lost", () => line.onError("The connection was lost."), "Delete", /connection was lost/],
  ["hit the time limit", () => line.onDone("Delete the", "limit"), "Delete the", /nine minutes/],
])("never sends half a message when the last words %s", async (_, end, kept, problem) => {
  const { user, createConversation } = newChat();
  await speak(user);
  act(() => line.onText("Delete"));
  await user.keyboard("{Enter}");
  act(end);
  expect(box().value).toBe(kept);
  expect(screen.getByRole("alert").textContent).toMatch(problem);
  expect(createConversation).not.toHaveBeenCalled();
  // It was about that message, which has now changed.
  await user.type(box(), "!");
  expect(screen.queryByRole("alert")).toBeNull();
  await user.keyboard("{Enter}");
  await screen.findByRole("heading", { name: "/c/chat" });
});

it("says when nothing was heard instead of sending nothing", async () => {
  const { user, createConversation } = newChat();
  await speak(user);
  await user.click(button("Send message"));
  act(() => line.onDone(""));
  expect(screen.getByRole("alert").textContent).toMatch(/Nothing was heard/);
  expect(createConversation).not.toHaveBeenCalled();
});

it.each([
  ["NotAllowedError", /blocking the microphone/],
  ["NotFoundError", /No microphone was found/],
  ["NotReadableError", /Another app may be using it/],
])("explains a microphone that did not open: %s", async (name, text) => {
  vi.mocked(openMicrophone).mockRejectedValueOnce(new DOMException("", name));
  const { user } = newChat({ text: "Keep this" });
  await user.click(await screen.findByRole("button", { name: "Dictate" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(text);
  expect(box().value).toBe("Keep this");
  expect(tones()).toEqual([]);
  expect(dictate).not.toHaveBeenCalled();
});

it("lets go of a microphone that opens after the person gave up", async () => {
  let allow!: () => void;
  const close = vi.fn();
  vi.mocked(openMicrophone).mockReturnValueOnce(
    new Promise((resolve) => (allow = () => resolve({ close, finish: async () => undefined }))),
  );
  const { user } = newChat();
  await user.click(await screen.findByRole("button", { name: "Dictate" }));
  await user.click(button("Stop dictation"));
  await act(async () => allow());
  expect(close).toHaveBeenCalledOnce();
  expect(button("Dictate")).toBeTruthy();
  expect(dictate).not.toHaveBeenCalled();
});

it("finishes what was said when the microphone is unplugged", async () => {
  const { user } = newChat();
  await speak(user);
  act(() => line.onText("Add a"));
  act(() => microphone.lose());
  await waitFor(() => expect(line.stop).toHaveBeenCalledOnce());
  act(() => line.onDone("Add a toggle."));
  expect(box().value).toBe("Add a toggle.");
});

it("shows a spoken file as a mention, from the repositories of the chat", async () => {
  const { user } = newChat({
    repo: { slug: "team/ledger", ref: { tla: "FIN", repo: "ledger" } },
  });
  await speak(user);
  expect(line.files).toEqual([{ query: { tla: "FIN", repo: "ledger" }, prefix: "" }]);
  act(() => line.onText('In @"db/migration.sql" add a role'));
  const chip = message().querySelector("[data-path], [title*='migration.sql']");
  expect(chip?.textContent).toContain("migration.sql");
  expect(message().textContent).not.toContain('@"');
  await user.keyboard("{Escape}");
  act(() => line.onDone('In @"db/migration.sql" add a role.'));
  expect(JSON.parse(localStorage.getItem(draftKey("", "me"))!)).toMatchObject({
    text: 'In @"db/migration.sql" add a role.',
  });
});

const running = taskDetail({
  status: "running",
  finishedAt: null,
  workflow: "conversation",
  chat: { execute: true, edit: true, images: false, intent: "ask", scopeVersion: 3 },
  model: "vertex:gemini-3-pro",
});
function openChat(client: Partial<AgentFactoryClient> = {}) {
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>(async () => ({ seq: 9 }) as never);
  renderPage(
    <ComposerDock>
      <TaskPage />
    </ComposerDock>,
    {
      path: "/c/:id",
      route: "/c/" + running.id,
      client: {
        getTask: async () => running,
        listEvents: async () => ({ events: [] }),
        async *streamEvents() {
          yield* [];
        },
        catalog: async () => catalog(),
        sendMessage,
        dictate,
        ...client,
      },
    },
  );
  return { sendMessage, user: userEvent.setup() };
}

it.each([
  ["steers with", "{Enter}", false],
  ["queues with", "{Meta>}{Enter}{/Meta}", true],
])("%s the whole dictation while a task works", async (_, keys, queued) => {
  const { sendMessage, user } = openChat();
  // The task can still be stopped, and the microphone stands beside that.
  const dictateButton = await screen.findByRole("button", { name: "Dictate" });
  expect(dictateButton.nextElementSibling).toBe(button("Stop task"));
  await speak(user);
  expect(screen.queryByRole("button", { name: "Stop task" })).toBeNull();
  act(() => line.onText("Also run"));
  await user.keyboard(keys);
  expect(sendMessage).not.toHaveBeenCalled();
  act(() => line.onDone("Also run the tests."));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  const [, sent] = sendMessage.mock.calls[0]!;
  expect(sent).toMatchObject({ text: "Also run the tests." });
  expect(!!(sent as { queue?: boolean }).queue).toBe(queued);
});

it("stops listening when the page goes away", async () => {
  const { user } = newChat();
  await speak(user);
  const { cancel } = line;
  const { close } = microphone;
  cleanup();
  expect(cancel).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

/** The bars the meter draws for these levels on its next frame, left to right. */
function meter(levels: number[], reducedMotion = false) {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  if (reducedMotion) vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: true }));
  const bars: { x: number; height: number }[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    setTransform() {},
    clearRect: () => bars.splice(0),
    fillRect: (x: number, _y: number, _width: number, height: number) => bars.push({ x, height }),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(100);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(20);
  const heard = { current: [] as number[] };
  render(<Waveform levels={heard} />);
  heard.current.push(...levels);
  const next = (ms: number) => {
    act(() => void vi.advanceTimersByTime(ms));
    return [...bars].sort((a, b) => a.x - b.x);
  };
  return { next, heard };
}

it("draws louder speech as taller bars, silence as dots, the newest at the right", () => {
  const { next } = meter([0, 0.25, 1]);
  const bars = next(200);
  expect(bars.map((bar) => bar.height)).toEqual([2, 5, 20]);
  expect(bars.at(-1)!.x).toBe(98);
  vi.useRealTimers();
});

it("grows the newest bar in, but not with reduced motion", () => {
  for (const [reduced, heights] of [
    [false, [10, 2]],
    [true, [10, 20]],
  ] as const) {
    const { next } = meter([0.5, 1], reduced);
    expect(next(16).map((bar) => bar.height)).toEqual(heights);
    cleanup();
    vi.useRealTimers();
  }
});
