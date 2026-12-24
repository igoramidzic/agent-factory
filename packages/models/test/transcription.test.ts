/** Live transcription over a stand-in for each provider's WebSocket. Nothing leaves the process. */

import { loadEnv } from "@af/core";
import { expect, it, vi } from "vitest";
import {
  createTranscriber,
  transcriptionLocation,
  type TranscriberOptions,
} from "../src/transcription";

// Keep the real connection without looking up local Google credentials.
vi.mock(import("@ai-sdk/google-vertex"), async (load) => {
  const sdk = await load();
  return {
    ...sdk,
    createVertex: (options) =>
      sdk.createVertex({
        ...options,
        googleAuthOptions: {
          authClient: { getAccessToken: async () => ({ token: "test-token" }) } as never,
        },
      }),
  };
});

type Message = Record<string, unknown>;
/** A provider that answers each message it gets. */
function provider(answer: (message: Message, reply: (message: object) => void) => void) {
  const seen: { url: string; messages: Message[] } = { url: "", messages: [] };
  class Socket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    bufferedAmount = 0;
    binaryType = "arraybuffer";
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onclose: ((event: Event) => void) | null = null;
    constructor(url: string | URL) {
      super();
      seen.url = String(url);
      setTimeout(() => {
        this.readyState = 1;
        this.emit("open", new Event("open"));
      });
    }
    private emit(name: "open" | "message" | "close", event: Event) {
      this[`on${name}`]?.(event);
      this.dispatchEvent(event);
    }
    send(data: string) {
      const message = JSON.parse(data) as Message;
      seen.messages.push(message);
      answer(message, (reply) =>
        "close" in reply
          ? this.close()
          : this.emit("message", new MessageEvent("message", { data: JSON.stringify(reply) })),
      );
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.emit("close", Object.assign(new Event("close"), { code: 1000, reason: "" }));
    }
  }
  return { seen, webSocket: Socket as unknown as NonNullable<TranscriberOptions["webSocket"]> };
}

async function transcribe(
  env: Record<string, string>,
  webSocket: NonNullable<TranscriberOptions["webSocket"]>,
) {
  const transcriber = createTranscriber(loadEnv(env), { webSocket })!;
  const audio = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3, 4]));
      controller.close();
    },
  });
  const texts: string[] = [];
  let error: unknown;
  try {
    for await (const text of transcriber.transcribe(audio, new AbortController().signal))
      texts.push(text);
  } catch (caught) {
    error = caught;
  }
  return { transcriber, texts, error };
}

const openAI = {
  AF_TRANSCRIPTION_MODEL: "openai:gpt-live-transcribe",
  OPENAI_API_KEY: "test-key",
};
const heard = (type: "delta" | "completed", text: string) => ({
  type: "conversation.item.input_audio_transcription." + type,
  item_id: "1",
  [type === "delta" ? "delta" : "transcript"]: text,
});

it("adds up what OpenAI hears, and ends with its finished transcript", async () => {
  const { seen, webSocket } = provider((message, reply) => {
    if (message.type === "input_audio_buffer.append") {
      reply(heard("delta", "Add a"));
      reply(heard("delta", " toggle"));
    }
    if (message.type === "input_audio_buffer.commit") reply(heard("completed", "Add a toggle."));
  });
  const { transcriber, texts, error } = await transcribe(openAI, webSocket);
  expect(error).toBeUndefined();
  expect(transcriber.sampleRate).toBe(24_000);
  expect(texts).toEqual(["Add a", "Add a toggle", "Add a toggle."]);
  expect(seen.messages[0]).toMatchObject({
    type: "session.update",
    session: {
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24_000 },
          transcription: { model: "gpt-live-transcribe" },
        },
      },
    },
  });
  expect(seen.messages[1]).toMatchObject({ audio: "AQIDBA==" });
});

it("hears nothing in silence", async () => {
  const { webSocket } = provider((message, reply) => {
    if (message.type === "input_audio_buffer.commit") reply(heard("completed", ""));
  });
  const { texts, error } = await transcribe(openAI, webSocket);
  expect(error).toBeUndefined();
  expect(texts.join("")).toBe("");
});

it.each([
  ["reports a problem", { type: "error", error: { message: "No credit left" } }, /No credit left/],
  // Otherwise half a sentence would pass for all of it.
  ["hangs up before the last words", { close: true }, /transcript/i],
])("fails when the provider %s", async (_, last, message) => {
  const { webSocket } = provider((sent, reply) => {
    if (sent.type === "input_audio_buffer.append") reply(heard("delta", "Add a"));
    if (sent.type === "input_audio_buffer.commit") reply(last);
  });
  const { texts, error } = await transcribe(openAI, webSocket);
  expect(texts).toEqual(["Add a"]);
  expect(String(error)).toMatch(message);
});

it.each<{ name: string; env: Record<string, string>; host: string }>([
  {
    name: "google",
    env: {
      AF_TRANSCRIPTION_MODEL: "google:gemini-transcribe-live-1",
      GOOGLE_GENERATIVE_AI_API_KEY: "test-key",
    },
    host: "generativelanguage.googleapis.com",
  },
  {
    name: "vertex",
    env: {
      AF_TRANSCRIPTION_MODEL: "vertex:gemini-transcribe-live-1",
      GOOGLE_VERTEX_PROJECT: "test-project",
      GOOGLE_VERTEX_LOCATION: "europe-west4",
    },
    host: "eu",
  },
])("lets Gemini on $name replace what it settled on earlier", async ({ env, host }) => {
  const { seen, webSocket } = provider((message, reply) => {
    if (message.setup) reply({ setupComplete: {} });
    const input = message.realtimeInput as { audio?: object; audioStreamEnd?: true } | undefined;
    if (input?.audio) {
      reply({ serverContent: { interimInputTranscription: { text: "It is on" } } });
      reply({ serverContent: { inputTranscription: { text: "It is on Tuesday." } } });
      reply({ serverContent: { interimInputTranscription: { text: "no wait" } } });
    }
    if (input?.audioStreamEnd) {
      // Smart mode applies the correction to the whole text.
      reply({ serverContent: { inputTranscription: { text: "It is on Wednesday." } } });
      reply({ serverContent: { turnComplete: true } });
    }
  });
  const { transcriber, texts, error } = await transcribe(env, webSocket);
  expect(error).toBeUndefined();
  expect(transcriber.sampleRate).toBe(16_000);
  expect(texts).toEqual([
    "It is on",
    "It is on Tuesday.",
    "It is on Tuesday. no wait",
    "It is on Wednesday.",
  ]);
  expect(new URL(seen.url).host).toContain(host);
  expect(JSON.stringify(seen.messages[0])).toContain('"mode":"SMART"');
});

it("transcribes in Europe for a service that runs there", () => {
  const at = (GOOGLE_VERTEX_LOCATION: string, AF_TRANSCRIPTION_LOCATION?: string) =>
    transcriptionLocation(
      loadEnv({
        GOOGLE_VERTEX_LOCATION,
        ...(AF_TRANSCRIPTION_LOCATION && { AF_TRANSCRIPTION_LOCATION }),
      }),
    );
  expect(at("europe-west4")).toBe("eu");
  expect(at("eu")).toBe("eu");
  expect(at("global")).toBe("us");
  expect(at("us-central1")).toBe("us");
  expect(at("us-central1", "eu")).toBe("eu");
});

it("is off without a model, and refuses one that cannot work", () => {
  const create = (env: Record<string, string>) => createTranscriber(loadEnv(env));
  expect(create({})).toBeUndefined();
  expect(() => create({ AF_TRANSCRIPTION_MODEL: "openai:gpt-live-transcribe" })).toThrow(
    /OPENAI_API_KEY/,
  );
  expect(() => create({ AF_TRANSCRIPTION_MODEL: "google:gemini-transcribe-live-1" })).toThrow(
    /GOOGLE_GENERATIVE_AI_API_KEY/,
  );
  expect(() => create({ AF_TRANSCRIPTION_MODEL: "vertex:gemini-transcribe-live-1" })).toThrow(
    /GOOGLE_VERTEX_PROJECT/,
  );
  expect(() => create({ AF_TRANSCRIPTION_MODEL: "google:gemini-transcribe-1" })).toThrow(
    /live transcription model/,
  );
  expect(() => create({ AF_TRANSCRIPTION_MODEL: "anthropic:claude-live" })).toThrow(
    /Unknown transcription provider "anthropic"/,
  );
});
