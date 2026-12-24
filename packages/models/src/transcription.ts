/**
 * `AF_TRANSCRIPTION_MODEL` to a live transcriber. The AI SDK opens each provider's socket.
 * What is left here is how each one reports a transcript: OpenAI adds words and replaces them all
 * once at the end, and Gemini's smart mode sends a cleaned version of the whole session at every pause.
 */

import { createGoogle } from "@ai-sdk/google";
import { createVertex } from "@ai-sdk/google-vertex";
import { createOpenAI } from "@ai-sdk/openai";
import type { Env, Transcriber } from "@af/core";
import { NoTranscriptGeneratedError, streamTranscription } from "ai";
import WebSocket from "ws";
import { parseModelName, requireKey } from "./models";

type Model = Parameters<typeof streamTranscription>[0]["model"];
type StreamOptions = Pick<
  Parameters<typeof streamTranscription>[0],
  "providerOptions" | "includeRawChunks"
>;
type SocketConstructor = NonNullable<NonNullable<Parameters<typeof createOpenAI>[0]>["webSocket"]>;

export interface TranscriberOptions {
  /** Replaces the providers' WebSocket; for tests. */
  webSocket?: SocketConstructor;
}

type Part =
  | { type: "transcript-delta"; delta: string }
  | { type: "transcript-final"; text: string }
  | { type: "raw"; rawValue: unknown }
  | { type: "error"; error: unknown }
  | { type: "transcript-partial" };

/** Folds a stream's parts into the whole text heard so far. Undefined: nothing new. */
type Reader = (part: Part) => string | undefined;

function openAIReader(): Reader {
  let text = "";
  return (part) => {
    if (part.type === "transcript-delta") return (text += part.delta);
    // The finished transcript covers the whole recording, which is sent as one turn.
    if (part.type === "transcript-final") return (text = part.text);
    return undefined;
  };
}

const join = (before: string, after: string) =>
  before && after && !/\s$/.test(before) && !/^\s/.test(after)
    ? `${before} ${after}`
    : before + after;

/**
 * Reads the messages themselves: the SDK adds up final transcripts, but in smart mode each one
 * replaces everything before it.
 */
function geminiReader(): Reader {
  let settled = "";
  return (part) => {
    if (part.type !== "raw") return undefined;
    const { serverContent } = part.rawValue as {
      serverContent?: {
        inputTranscription?: { text?: string };
        interimInputTranscription?: { text?: string };
      };
    };
    const final = serverContent?.inputTranscription?.text;
    if (final) return (settled = final);
    const interim = serverContent?.interimInputTranscription?.text;
    // Google does not say whether an interim repeats what is already settled.
    if (interim) return interim.startsWith(settled) ? interim : join(settled, interim);
    return undefined;
  };
}

function transcriber(
  model: Model,
  sampleRate: number,
  createReader: () => Reader,
  options: StreamOptions,
): Transcriber {
  return {
    sampleRate,
    async *transcribe(audio, signal) {
      const read = createReader();
      let heard = "";
      const { fullStream } = streamTranscription({
        model,
        audio,
        inputAudioFormat: { type: "audio/pcm", rate: sampleRate },
        abortSignal: signal,
        ...options,
      });
      try {
        for await (const part of fullStream) {
          if (part.type === "error") throw part.error;
          const text = read(part);
          if (text !== undefined) yield (heard = text);
        }
      } catch (error) {
        // The SDK treats silence as a failure. After words, it means the connection was lost.
        if (heard || !NoTranscriptGeneratedError.isInstance(error)) throw error;
      }
    },
  };
}

/** Transcription on Vertex AI is offered in these two places only. */
export function transcriptionLocation(
  env: Pick<Env, "AF_TRANSCRIPTION_LOCATION" | "GOOGLE_VERTEX_LOCATION">,
): "us" | "eu" {
  return env.AF_TRANSCRIPTION_LOCATION ?? (/^eu/.test(env.GOOGLE_VERTEX_LOCATION) ? "eu" : "us");
}

/** Throws for a model no provider here can stream, so a wrong setting stops the start. */
export function createTranscriber(
  env: Env,
  options: TranscriberOptions = {},
): Transcriber | undefined {
  const name = env.AF_TRANSCRIPTION_MODEL;
  if (!name) return undefined;
  const [provider, id] = parseModelName(name, env.AF_MODEL_PROVIDER);
  if (!id.includes("live"))
    throw new Error(
      `AF_TRANSCRIPTION_MODEL needs a live transcription model, such as vertex:gemini-transcribe-live-1 or openai:gpt-live-transcribe, not "${name}".`,
    );
  // Vertex signs in with a header, which Node's own WebSocket leaves out.
  const webSocket = options.webSocket ?? (WebSocket as unknown as SocketConstructor);
  const gemini = {
    providerOptions: { google: { mode: "SMART" } },
    includeRawChunks: true,
  } satisfies StreamOptions;
  switch (provider) {
    case "openai": {
      const apiKey = requireKey(env.OPENAI_API_KEY, "openai", "OPENAI_API_KEY");
      const model = createOpenAI({ apiKey, webSocket }).transcription(id);
      return transcriber(model, 24_000, openAIReader, {});
    }
    case "google": {
      const apiKey = requireKey(
        env.GOOGLE_GENERATIVE_AI_API_KEY,
        "google",
        "GOOGLE_GENERATIVE_AI_API_KEY",
      );
      const model = createGoogle({ apiKey, webSocket }).transcription(id);
      return transcriber(model, 16_000, geminiReader, gemini);
    }
    case "vertex": {
      const project = requireKey(env.GOOGLE_VERTEX_PROJECT, "vertex", "GOOGLE_VERTEX_PROJECT");
      const location = transcriptionLocation(env);
      const model = createVertex({ project, location, webSocket }).transcription(id);
      return transcriber(model, 16_000, geminiReader, gemini);
    }
    default:
      throw new Error(
        `Unknown transcription provider "${provider}" in "${name}". Known: vertex, google, openai.`,
      );
  }
}
