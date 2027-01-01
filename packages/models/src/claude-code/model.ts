/** Makes a model of our loop's kind out of processes of Claude Code, one for each run. */

import { isTracing, type LanguageModel } from "@af/core";
import type { LanguageModelMiddleware } from "ai";
import { tracedModel } from "../traced";
import { failure, type Answer, type ClaudeRun, type Result, type Session } from "./session";

type Model = Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0]["model"];
type Options = Parameters<Model["doStream"]>[0];
type StreamPart =
  Awaited<ReturnType<Model["doStream"]>>["stream"] extends ReadableStream<infer Part>
    ? Part
    : never;
type Message = Options["prompt"][number];
type ToolPart = Extract<Message, { role: "tool" }>["content"][number];
type FinishReason = Extract<StreamPart, { type: "finish" }>["finishReason"]["unified"];

const FINISHED: Record<string, FinishReason> = {
  tool_use: "tool-calls",
  end_turn: "stop",
  stop_sequence: "stop",
  max_tokens: "length",
  refusal: "content-filter",
};

const textOf = (message: Message): string =>
  typeof message.content === "string"
    ? message.content
    : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

function resultOf(part: Extract<ToolPart, { type: "tool-result" }>): Result {
  const { output } = part;
  if (output.type === "text" || output.type === "error-text")
    return { text: output.value, isError: output.type === "error-text" };
  if (output.type === "execution-denied")
    return { text: output.reason ?? "It was denied.", isError: true };
  return { text: JSON.stringify(output.value), isError: output.type === "error-json" };
}

/** See `languageModel` of `ClaudeCode`. `start`: begins a process. */
export function claudeModel(
  start: (run: ClaudeRun, ended: () => void) => Promise<Session>,
  modelId: string,
  once: boolean,
): LanguageModel {
  /**
   * Of this one alone: the same work can be done twice at once, each time with another one. By the
   * instructions and the message that each began with.
   */
  const mine = new Set<{ session: Session; system: string; prompt: string }>();

  async function step(options: Options): Promise<Answer> {
    const { abortSignal, reasoning, maxOutputTokens, tools = [] } = options;
    abortSignal?.throwIfAborted();
    const [before, messages] = [
      options.prompt.filter(({ role }) => role === "system"),
      options.prompt.filter(({ role }) => role !== "system"),
    ];
    const system = before.map(textOf).join("\n\n");
    const prompt = textOf(messages[0]!);
    const known = [...mine].find((run) => run.prompt === prompt && system.startsWith(run.system));
    if (messages.length > 1) {
      if (!known) throw failure("The run is over.", 500);
      const last = messages.at(-1)!;
      // Its instructions cannot change any more. What our loop adds to them goes with the rest.
      const more = [
        last.role === "user" && textOf(last),
        system.slice(known.system.length).trim(),
      ].filter(Boolean);
      const results =
        last.role === "tool" ? last.content.filter((part) => part.type === "tool-result") : [];
      known.session.reply(
        results.map((part) => ({ call: part.toolCallId, ...resultOf(part) })),
        more.join("\n\n"),
      );
      return known.session.next(abortSignal);
    }
    known?.session.end(failure("The run began again.", 500));
    const run: ClaudeRun = {
      model: modelId,
      system,
      tools: tools.filter((tool) => tool.type === "function"),
      effort: reasoning,
      maxOutputTokens,
      prompt: [{ type: "text", text: prompt }],
    };
    const session = await start(run, () => mine.delete(entry));
    const entry = { session, system, prompt };
    mine.add(entry);
    const answer = await session.next(abortSignal);
    if (once) session.end(failure("The run is over.", 500));
    return answer;
  }

  const model: Model = {
    specificationVersion: "v4",
    provider: "claude-code",
    modelId,
    supportedUrls: {},
    doGenerate: () => Promise.reject(new Error("Claude Code only streams.")),
    async doStream(options) {
      const parts = partsOf(await step(options));
      return {
        stream: new ReadableStream<StreamPart>({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
  return isTracing() ? tracedModel(model) : model;
}

/** A whole answer, as the parts of a stream. */
function partsOf({ model, blocks, stop, usage }: Answer): StreamPart[] {
  const fresh = usage.input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  return [
    { type: "stream-start", warnings: [] },
    { type: "response-metadata", modelId: model },
    ...[...blocks].flatMap(([index, { type, id, name, text }]): StreamPart[] => {
      if (type === "tool_use")
        return [{ type: "tool-call", toolCallId: id, toolName: name, input: text || "{}" }];
      if (type !== "text" || !text) return [];
      const part = { id: String(index) };
      return [
        { type: "text-start", ...part },
        { type: "text-delta", ...part, delta: text },
        { type: "text-end", ...part },
      ];
    }),
    {
      type: "finish",
      finishReason: { unified: FINISHED[stop] ?? "other", raw: stop },
      usage: {
        inputTokens: {
          total: fresh + cacheRead + cacheWrite,
          noCache: fresh,
          cacheRead,
          cacheWrite,
        },
        outputTokens: { total: usage.output_tokens ?? 0, text: undefined, reasoning: undefined },
      },
    },
  ];
}
