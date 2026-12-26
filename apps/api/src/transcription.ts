/**
 * Dictation: one WebSocket carries a person's voice in and the text back out. Both share the
 * connection because a deployment can run several instances, and only one of them has the audio.
 */

import {
  dictate,
  dictationCleanUp,
  ROUTES,
  spokenFiles,
  TOKEN_PROTOCOL,
  transcriptionCommandSchema,
  type LanguageModel,
  type SpokenFiles,
  type Transcriber,
  type TranscriptionEvent,
} from "@af/core";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { READ_MS, type Catalog } from "./catalog";
import { userOf } from "./http";

export interface Transcription {
  transcriber: Transcriber;
  /** Tidies the text. Absent: the transcriber's own text is final. */
  cleanUpModel?: LanguageModel;
  /** Shorter in tests. */
  limits?: Partial<Limits>;
}

interface Limits {
  /** Gemini ends a connection after ten minutes. This leaves it time for the last words. */
  seconds: number;
  /** A microphone never stops sending. This long without audio, whoever was there has gone. */
  silentMs: number;
  /** The last words normally take under two seconds. */
  finishMs: number;
}

const LIMITS: Limits = { seconds: 9 * 60, silentMs: 15_000, finishMs: 8000 };
/** Dictations one person may have open, such as a tab that has not noticed it was closed. */
const AT_ONCE = 3;
/** The largest message. A client sends about a tenth of a second at a time, 5 kB. */
export const MAX_AUDIO_FRAME = 256 * 1024;

const FAILED = "Dictation stopped working. Try again.";

/** A browser cannot set headers on a WebSocket, so its token comes as an offered protocol. */
export function socketAuthorization({ headers }: FastifyRequest): string | undefined {
  const token = headers["sec-websocket-protocol"]
    ?.split(",")
    .map((protocol) => protocol.trim())
    .find((protocol) => protocol.startsWith(TOKEN_PROTOCOL));
  return token ? `Bearer ${token.slice(TOKEN_PROTOCOL.length)}` : headers.authorization;
}

export function registerTranscription(
  api: FastifyInstance,
  { transcriber, cleanUpModel, limits }: Transcription,
  catalog: Catalog,
): void {
  const { seconds, silentMs, finishMs } = { ...LIMITS, ...limits };
  const longest = seconds * transcriber.sampleRate * 2;
  const open = new Map<string, number>();

  api.get(ROUTES.transcription, { websocket: true }, (socket, request) => {
    const send = (event: TranscriptionEvent) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
    };
    const user = userOf(request);
    const others = open.get(user) ?? 0;
    if (others >= AT_ONCE) {
      send({ type: "error", message: "You are already dictating in another tab." });
      socket.close();
      return;
    }
    open.set(user, others + 1);

    const gone = new AbortController();
    let speaking = true;
    let stopped = false;
    let audio!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        audio = controller;
      },
      // The transcriber has stopped listening, and more audio would be an error.
      cancel() {
        speaking = false;
      },
    });
    let received = 0;
    let shown = "";
    let cut: "limit" | "late" | undefined;
    let ended = false;
    let timer = setTimeout(() => gone.abort(), silentMs);

    /** Whoever left or got their text can start another one right away. */
    function end() {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      const left = (open.get(user) ?? 1) - 1;
      if (left) open.set(user, left);
      else open.delete(user);
      gone.abort();
    }
    function finish(event: TranscriptionEvent) {
      if (ended) return;
      send(event);
      end();
      socket.close();
    }
    const done = (text: string) => finish({ type: "done", text, ...(cut && { cut }) });
    let foundFiles!: (files: SpokenFiles) => void;
    const files = new Promise<SpokenFiles>((resolve) => (foundFiles = resolve));
    let asked = false;
    function command(text: string) {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return;
      }
      const { data } = transcriptionCommandSchema.safeParse(json);
      if (data?.type === "stop") stop();
      if (data?.type !== "files" || asked) return;
      asked = true;
      const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(READ_MS)]);
      void Promise.all(
        data.sources.map(({ query, prefix }) =>
          catalog.files(user, query, signal).then(
            ({ paths }) => paths.map((path) => prefix + path),
            // Dictation works without them.
            () => [],
          ),
        ),
      ).then((paths) => foundFiles(spokenFiles(paths.flat())));
    }
    function stop() {
      if (!speaking) return;
      speaking = false;
      stopped = true;
      audio.close();
      if (!asked) foundFiles(spokenFiles([]));
      clearTimeout(timer);
      // The words so far are worth more than the last few.
      timer = setTimeout(() => {
        cut ??= "late";
        done(shown);
      }, finishMs);
    }

    socket.on("message", (data, isBinary) => {
      if (!speaking || ended) return;
      if (!isBinary) return command((data as Buffer).toString());
      timer.refresh();
      const bytes = data as Buffer;
      received += bytes.byteLength;
      audio.enqueue(new Uint8Array(bytes));
      if (received >= longest) {
        cut = "limit";
        stop();
      }
    });
    socket.on("close", end);
    gone.signal.addEventListener("abort", () => {
      // Nothing was finished: the sender went quiet.
      if (!ended) finish({ type: "error", message: "No sound arrived from your microphone." });
    });

    dictate(transcriber.transcribe(stream, gone.signal), {
      onText(text) {
        shown = text;
        send({ type: "text", text });
      },
      signal: gone.signal,
      cleanUp: cleanUpModel && dictationCleanUp(cleanUpModel),
      files,
    })
      .then((text) => {
        if (!stopped) throw new Error("the transcriber ended before the speaker did");
        done(text);
      })
      .catch((error: unknown) => {
        if (ended) return;
        request.log.warn(
          `Dictation failed: ${error instanceof Error ? error.message : "unknown error"}`,
        );
        finish({ type: "error", message: FAILED });
      });
  });
}
