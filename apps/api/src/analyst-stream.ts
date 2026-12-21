import { createParser, type EventSourceMessage } from "eventsource-parser";

const MAX_STREAM_BYTES = 1024 * 1024;
const MAX_ANSWER_BYTES = 16 * 1024;
const deltas = new Set(["message", "text", "token", "content", "delta", "chunk"]);
const finals = new Set(["final", "answer", "done", "complete"]);

function invalid(): never {
  // Parse errors and upstream error frames can include private text.
  throw new Error("Invalid Codebase Analyst response.");
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function assistant(value: Record<string, unknown>) {
  if (value.error || value.type === "error" || value.event === "error") invalid();
  if (value.role !== undefined && value.role !== "assistant") return false;
  const kind = value.type ?? value.event;
  return kind === undefined || (typeof kind === "string" && (deltas.has(kind) || finals.has(kind)));
}

/** Only assistant text is evidence. Never forward steps, reasoning or tool frames. */
function frame({ event = "message", data }: EventSourceMessage) {
  if (event === "error") invalid();
  if (!deltas.has(event) && !finals.has(event)) return;
  if (data.trim() === "[DONE]") return { final: true, text: "" };

  let value: unknown = data;
  if (/^\s*[{["]/.test(data)) {
    try {
      value = JSON.parse(data);
    } catch {
      invalid();
    }
  }
  if (object(value)) {
    if (!assistant(value)) return;
    const kind = value.type ?? value.event;
    if (typeof kind === "string" && finals.has(kind)) event = kind;
    value =
      value.delta ??
      value.content ??
      value.text ??
      value.token ??
      value.message ??
      value.answer ??
      value.data;
    if (object(value)) {
      if (!assistant(value)) return;
      value = value.content ?? value.text;
    }
  }
  const final = finals.has(event);
  if (typeof value === "string") return { final, text: value };
  if (event === "done" || event === "complete") return { final, text: "" };
  if (final) invalid();
  return;
}

/** Handle arbitrarily split UTF-8 and SSE frames without retaining the raw stream. */
export async function readAnalystStream(body: ReadableStream<Uint8Array>): Promise<string> {
  let bytes = 0;
  let answerBytes = 0;
  let text = "";
  let final = false;
  const parser = createParser({
    onError: invalid,
    onEvent(message) {
      if (final) return;
      const part = frame(message);
      if (!part) return;
      final = part.final;
      // Some services repeat the full answer after streaming its tokens.
      if (final && part.text) {
        text = "";
        answerBytes = 0;
      }
      answerBytes += Buffer.byteLength(part.text);
      if (answerBytes > MAX_ANSWER_BYTES) invalid();
      text += part.text;
    },
  });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reader = body.getReader();
  let tail = "";
  try {
    while (!final) {
      const { done, value } = await reader.read();
      if (done) {
        decoder.decode();
        // A clean EOF after a blank line is also a valid end of the stream.
        if (!/(?:\r\n|\r(?!\n)|\n){2}$/.test(tail)) invalid();
        break;
      }
      bytes += value.byteLength;
      if (bytes > MAX_STREAM_BYTES) invalid();
      const chunk = decoder.decode(value, { stream: true });
      tail = (tail + chunk.slice(-4)).slice(-4);
      parser.feed(chunk);
    }
    return text.trim() || invalid();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
