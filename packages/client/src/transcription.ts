import {
  TOKEN_PROTOCOL,
  TRANSCRIPTION_PROTOCOL,
  transcriptionEventSchema,
  type DictationFiles,
  type TranscriptionCommand,
  type TranscriptionEvent,
} from "@af/core/api-contract";

/** `limit`: it had reached its longest. `late`: the last words did not come back in time. */
export type DictationCut = NonNullable<Extract<TranscriptionEvent, { type: "done" }>["cut"]>;

export interface DictationHandlers {
  /** Everything dictated so far, replacing what came before. */
  onText(text: string): void;
  /** The final text. `cut` says why some of what was said may be missing from it. */
  onDone(text: string, cut?: DictationCut): void;
  /** Dictation cannot go on. The last `onText` is all there will be. */
  onError(message: string): void;
}

export interface Dictation {
  /** Mono PCM16 at the catalog's `transcription.sampleRate`. Kept until the connection opens. */
  send(audio: Uint8Array<ArrayBuffer>): void;
  /** No more audio. `onDone` follows with the final text. */
  stop(): void;
  /** Hangs up. No handler is called again. */
  cancel(): void;
}

const CONNECT_MS = 10_000;
/** Longer than the server's own limit for the last words. */
const FINISH_MS = 12_000;
const LOST = "The connection for dictation was lost. Try again.";

export function openDictation(
  target: string,
  token: string | undefined,
  handlers: DictationHandlers,
  files: DictationFiles = [],
  Socket: typeof WebSocket = WebSocket,
): Dictation {
  const page = (globalThis as { location?: { href: string } }).location?.href;
  const url = new URL(target, page);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new Socket(url, [
    TRANSCRIPTION_PROTOCOL,
    ...(token ? [TOKEN_PROTOCOL + token] : []),
  ]);
  const waiting: (Uint8Array<ArrayBuffer> | string)[] = [];
  let over = false;
  let timer = setTimeout(() => fail("Could not connect for dictation. Try again."), CONNECT_MS);

  function end() {
    over = true;
    clearTimeout(timer);
    waiting.length = 0;
    socket.close();
  }
  function fail(message = LOST) {
    if (over) return;
    end();
    handlers.onError(message);
  }
  function post(data: Uint8Array<ArrayBuffer> | string) {
    if (over) return;
    if (socket.readyState === Socket.CONNECTING) waiting.push(data);
    else if (socket.readyState === Socket.OPEN) socket.send(data);
  }

  const command = (value: TranscriptionCommand) => post(JSON.stringify(value));
  if (files.length) command({ type: "files", sources: files });

  socket.addEventListener("open", () => {
    clearTimeout(timer);
    for (const data of waiting.splice(0)) post(data);
  });
  socket.addEventListener("message", ({ data }) => {
    if (over) return;
    let event;
    try {
      event = transcriptionEventSchema.parse(JSON.parse(String(data)));
    } catch {
      return fail();
    }
    if (event.type === "text") return handlers.onText(event.text);
    if (event.type === "error") return fail(event.message);
    end();
    handlers.onDone(event.text, event.cut);
  });
  // An error is always followed by a close.
  socket.addEventListener("close", () => fail());

  let stopped = false;
  return {
    send(audio) {
      if (!stopped) post(audio);
    },
    stop() {
      if (stopped || over) return;
      stopped = true;
      command({ type: "stop" });
      clearTimeout(timer);
      timer = setTimeout(() => fail(), FINISH_MS);
    },
    cancel() {
      if (!over) end();
    },
  };
}
