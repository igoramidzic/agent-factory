import type { LanguageModel } from "@af/core";
import { streamText } from "ai";
import { describe, expect, it } from "vitest";
import { createModelRegistry } from "../src/models";
import { watchModel } from "../src/watched";

/** Asks a model once, without a second try. */
async function ask(model: LanguageModel) {
  const result = streamText({ model, prompt: "Hello", maxRetries: 0, onError: () => {} });
  await result.consumeStream();
}

/** A model whose provider answers every request like this. */
const answering = (respond: () => Promise<Response>) =>
  createModelRegistry(
    { AF_MODEL_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test", GOOGLE_VERTEX_LOCATION: "x" },
    { fetch: respond },
  ).languageModel("claude");
const refused = (status: number, message: string) =>
  Response.json({ type: "error", error: { type: "error", message } }, { status });
const refusing = (status: number, message = "no") =>
  answering(async () => refused(status, message));

const EVENTS = [
  {
    type: "message_start",
    message: {
      id: "m",
      type: "message",
      role: "assistant",
      content: [],
      model: "claude-fallback",
      stop_reason: null,
      stop_sequence: null,
      usage: {
        input_tokens: 20,
        output_tokens: 1,
        cache_read_input_tokens: 70,
        cache_creation_input_tokens: 10,
      },
    },
  },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } },
  { type: "content_block_stop", index: 0 },
];
const END = [
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } },
  { type: "message_stop" },
];
const OVERLOADED = [
  { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
] as const;
const streamed = (events: readonly object[]) => () =>
  new Response(
    events
      .map((event) => {
        const { type } = event as { type: string };
        return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
      })
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
const streaming = (events: readonly object[]) => answering(async () => streamed(events)());

describe("a watched model", () => {
  it("counts every request, and knows which model answered", async () => {
    const watched = watchModel(streaming([...EVENTS, ...END]));
    await ask(watched.model);
    await ask(watched.model);
    expect(watched).toMatchObject({
      usage: { inputTokens: 200, cachedInputTokens: 140, outputTokens: 18 },
      failure: null,
    });
    // Another one than was asked for. The provider lets it take over without a word.
    expect([...watched.served]).toEqual(["claude-fallback"]);
  });

  it.each([
    [400, "You have reached your specified API usage limits.", "limit"],
    [400, "Your credit balance is too low to access the API.", "limit"],
    [403, "This API method requires billing to be enabled.", "limit"],
    [429, "Quota exceeded for metric: generate_requests_per_model_per_day, limit: 250", "limit"],
    [429, "This request would exceed your organization's rate limit.", "busy"],
    // Gemini says this of its limits per minute.
    [429, "You exceeded your current quota, please check your plan and billing details.", "busy"],
    [529, "Overloaded", "busy"],
    [401, "invalid x-api-key", "key"],
    [403, "Permission denied", "key"],
    [404, "model: claude", "unknown_model"],
    [422, "Unprocessable", "rejected"],
    [500, "Internal server error", "unreachable"],
  ] as const)("sorts an answer of %i with “%s” into %s", async (status, message, failure) => {
    const watched = watchModel(refusing(status, message));
    await ask(watched.model);
    expect(watched.failure).toBe(failure);
  });

  it("forgets a failure once a later request goes well", async () => {
    let calls = 0;
    const good = streamed([...EVENTS, ...END]);
    const watched = watchModel(
      answering(async () => (calls++ ? good() : refused(429, "Slow down."))),
    );
    await ask(watched.model);
    expect(watched.failure).toBe("busy");
    await ask(watched.model);
    expect(watched.failure).toBeNull();
  });

  it("keeps the failure of one request when another goes well that was sent before it", async () => {
    let calls = 0;
    let answer = () => {};
    const waited = new Promise<void>((resolve) => (answer = resolve));
    const good = streamed([...EVENTS, ...END]);
    const watched = watchModel(
      answering(async () => {
        if (calls++) return refused(400, "Your credit balance is too low.");
        await waited;
        return good();
      }),
    );
    const first = ask(watched.model);
    await expect.poll(() => calls).toBe(1);
    await ask(watched.model);
    answer();
    await first;
    expect(watched.failure).toBe("limit");
  });

  it("knows how much time went to requests that came to nothing", async () => {
    const late = (response: () => Response) =>
      watchModel(
        answering(async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return response();
        }),
      );
    const [failed, good] = [late(() => refused(500, "no")), late(streamed([...EVENTS, ...END]))];
    await Promise.all([failed, good].map(({ model }) => ask(model)));
    expect(failed.lost).toBeGreaterThanOrEqual(25);
    expect(good.lost).toBe(0);
  });

  it("notices that no answer came, or that one broke off", async () => {
    const silent = watchModel(answering(() => Promise.reject(new TypeError("fetch failed"))));
    await ask(silent.model);
    expect(silent.failure).toBe("unreachable");
    const broken = watchModel(streaming([...EVENTS, ...OVERLOADED]));
    await ask(broken.model);
    expect(broken.failure).not.toBeNull();
  });
});
