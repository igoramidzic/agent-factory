import { expect, it, vi } from "vitest";
import { readAnalystStream } from "../src/analyst-stream";

function stream(text: string, split = false) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (split) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      } else controller.enqueue(bytes);
      controller.close();
    },
  });
}

it("reads split UTF-8 and CRLF frames, skipping steps, reasoning, tools and user input", async () => {
  const body = stream(
    [
      ": heartbeat",
      'event: step\ndata: {"message":"Starting"}',
      'data: {"type":"reasoning","text":"private"}',
      'data: {"role":"user","content":"Please"}',
      'data: {"message":{"role":"tool","content":"ignore"}}',
      'data: {"delta":{"type":"reasoning","text":"private"}}',
      'data: {"type":"delta","delta":{"content":"Café "}}',
      'event: token\ndata: "uses "',
      'data: {"event":"chunk","data":{"text":"a "}}',
      'data: {"message":{"role":"assistant","content":"graph"}}',
      "event: text\ndata: .\ndata: Next line.",
      "",
    ]
      .join("\n\n")
      .replaceAll("\n", "\r\n"),
    true,
  );
  await expect(readAnalystStream(body)).resolves.toBe("Café uses a graph.\nNext line.");
  expect(body.locked).toBe(false);
});

it.each([
  ['data: {"type":"final","answer":"Complete answer"}', "Complete answer"],
  ['event: final\ndata: {"text":"Complete answer"}', "Complete answer"],
  ["event: done\ndata: {}", "Partial"],
  ["data: [DONE]", "Partial"],
])("finishes promptly and cancels an open stream at %s", async (end, expected) => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode("data: Partial\n\n" + end + "\n\ndata: ignored\n\n"),
      );
    },
    cancel,
  });
  await expect(readAnalystStream(body)).resolves.toBe(expected);
  expect(cancel).toHaveBeenCalledOnce();
});

it.each([
  "data: [DONE]\n\n",
  'data: {"metadata":"private"}\n\n',
  'data: {"type":"step","data":"private"}\n\n',
  "data: text\n\nevent: error\ndata: private\n\n",
  'data: text\n\ndata: {"type":"error","message":"private"}\n\n',
  'data: text\n\ndata: {"error":"private"}\n\n',
  'data: text\n\nevent: final\ndata: {"unexpected":"private"}\n\n',
  'data: text\n\ndata: {"private":\n\n',
  "data: text\n\ndata: truncated",
  "data: text\r\n\r\ndata: truncated\r\n",
])(
  "rejects incomplete, unsupported or failed streams without returning diagnostics (%#)",
  async (data) => {
    await expect(readAnalystStream(stream(data))).rejects.toThrow(
      "Invalid Codebase Analyst response.",
    );
  },
);

it("propagates a network interruption without returning a partial answer", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("data: Partial\n\n"));
    },
    pull(controller) {
      controller.error(new Error("Lost connection"));
    },
  });
  await expect(readAnalystStream(body)).rejects.toThrow("Lost connection");
  expect(body.locked).toBe(false);
});

it("bounds both text and transport bytes and aborts before EOF", async () => {
  for (const data of [
    "data: " + "é".repeat(8192) + "\n\ndata: !\n\n",
    ":" + "x".repeat(1024 * 1024),
  ]) {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(data));
      },
      cancel,
    });
    await expect(readAnalystStream(body)).rejects.toThrow("Invalid Codebase Analyst response.");
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  }
});
