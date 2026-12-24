import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createClient } from "../src/client";
import { openDictation } from "../src/transcription";

class Socket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static last: Socket;
  readyState = 0;
  sent: unknown[] = [];
  constructor(
    readonly url: URL,
    readonly protocols: string[],
  ) {
    super();
    Socket.last = this;
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  send(data: unknown) {
    this.sent.push(typeof data === "string" ? JSON.parse(data) : data);
  }
  receive(data: unknown) {
    const text = typeof data === "string" ? data : JSON.stringify(data);
    this.dispatchEvent(new MessageEvent("message", { data: text }));
  }
  close() {
    this.readyState = 3;
    // As browsers do: also after this side hung up.
    this.dispatchEvent(new Event("close"));
  }
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const files = [{ query: { tla: "DEV", repo: "app" }, prefix: "" }];
const piece = () => new Uint8Array([1, 2]);
function dictate(...rest: [token?: string, sources?: typeof files]) {
  const handlers = { onText: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
  const dictation = openDictation(
    "https://app.example.test/v1/transcription",
    rest[0],
    handlers,
    rest[1],
    Socket as unknown as typeof WebSocket,
  );
  return { handlers, dictation, socket: Socket.last };
}

it("keeps what is said before the connection opens, in order", () => {
  const { dictation, socket } = dictate("af_secret", files);
  expect(String(socket.url)).toBe("wss://app.example.test/v1/transcription");
  expect(socket.protocols).toEqual(["af.transcription.v1", "af.token.af_secret"]);
  dictation.send(piece());
  expect(socket.sent).toEqual([]);
  socket.open();
  dictation.send(piece());
  dictation.stop();
  dictation.stop();
  dictation.send(piece());
  expect(socket.sent).toEqual([
    { type: "files", sources: files },
    piece(),
    piece(),
    { type: "stop" },
  ]);
});

it.each([undefined, "limit", "late"] as const)(
  "passes on each text and then the last one, cut short: %s",
  (cut) => {
    const { handlers, dictation, socket } = dictate();
    expect(socket.protocols).toEqual(["af.transcription.v1"]);
    socket.open();
    socket.receive({ type: "text", text: "Add" });
    dictation.stop();
    socket.receive({ type: "text", text: "Add a" });
    socket.receive({ type: "done", text: "Add a toggle.", ...(cut && { cut }) });
    expect(handlers.onText.mock.calls).toEqual([["Add"], ["Add a"]]);
    expect(handlers.onDone.mock.calls).toEqual([["Add a toggle.", cut]]);
    expect(socket.readyState).toBe(3);
    vi.runAllTimers();
    expect(handlers.onError).not.toHaveBeenCalled();
  },
);

it.each<[string, (test: ReturnType<typeof dictate>) => void, RegExp]>([
  [
    "the server cannot go on",
    ({ socket }) => socket.receive({ type: "error", message: "No sound." }),
    /^No sound\.$/,
  ],
  ["the connection drops", ({ socket }) => socket.close(), /connection for dictation was lost/],
  [
    "the server is not ours",
    ({ socket }) => socket.receive("<html>"),
    /connection for dictation was lost/,
  ],
  [
    "the last words never come",
    ({ dictation }) => {
      dictation.stop();
      vi.advanceTimersByTime(12_000);
    },
    /connection for dictation was lost/,
  ],
])("reports once when %s", (_, happen, message) => {
  const test = dictate();
  test.socket.open();
  happen(test);
  vi.runAllTimers();
  expect(test.handlers.onError).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(message));
  expect(test.handlers.onDone).not.toHaveBeenCalled();
  expect(test.socket.readyState).toBe(3);
});

it("gives up when no connection opens", () => {
  const { handlers } = dictate();
  vi.advanceTimersByTime(10_000);
  expect(handlers.onError).toHaveBeenCalledExactlyOnceWith(
    "Could not connect for dictation. Try again.",
  );
});

it("says nothing more once it was cancelled", () => {
  const { handlers, dictation, socket } = dictate();
  socket.open();
  dictation.cancel();
  dictation.cancel();
  dictation.send(piece());
  socket.receive({ type: "text", text: "Add" });
  vi.runAllTimers();
  expect(socket.sent).toEqual([]);
  for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
});

it("opens beside the rest of the API, wherever the page is served", () => {
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("location", { href: "http://localhost:5173/boxes/c/1" });
  const handlers = { onText: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
  createClient({ baseUrl: "/boxes", token: "af_secret" }).dictate(handlers);
  expect(String(Socket.last.url)).toBe("ws://localhost:5173/boxes/v1/transcription");
  expect(Socket.last.protocols).toContain("af.token.af_secret");
});
