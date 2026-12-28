/** Records every request to a model, those that failed included. */

import { startSpan, type LanguageModel } from "@af/core";
import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import { modelFailure } from "./watched";

type Call = Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0];
type Message = Call["params"]["prompt"][number];
type Part = Exclude<Message["content"], string>[number];
type Result = Extract<Part, { type: "tool-result" }>;
type Finish = Pick<Awaited<ReturnType<Call["model"]["doGenerate"]>>, "usage" | "finishReason">;

/** Characters of the messages that are kept of a request. A long chat sends all of them each time. */
const RECENT = 100_000;

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
/** What chat models take and give, in the form that tools for looking at them know best. */
interface ChatMessage {
  role: string;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

const callOf = (id: string, name: string, input: unknown): ToolCall => ({
  id,
  type: "function",
  function: { name, arguments: typeof input === "string" ? input : JSON.stringify(input) },
});

function resultText(output: Result["output"]): string {
  if (output.type === "text" || output.type === "error-text") return output.value;
  if (output.type === "execution-denied") return output.reason ?? "[denied]";
  if (output.type !== "content") return JSON.stringify(output.value);
  return output.value
    .map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
    .join("\n");
}

/** Without files and without the model's thinking, which providers sign for themselves. */
function messagesOf({ role, content }: Message): ChatMessage[] {
  if (typeof content === "string") return [{ role, content }];
  const results = content.flatMap((part) =>
    part.type === "tool-result"
      ? [{ role: "tool", tool_call_id: part.toolCallId, content: resultText(part.output) }]
      : [],
  );
  const text = content.flatMap((part) =>
    part.type === "text" ? [part.text] : part.type === "file" ? [`[${part.mediaType}]`] : [],
  );
  const calls = content.flatMap((part) =>
    part.type === "tool-call" ? [callOf(part.toolCallId, part.toolName, part.input)] : [],
  );
  if (!text.length && !calls.length) return results;
  const said = {
    role,
    content: text.join("\n") || null,
    ...(calls.length && { tool_calls: calls }),
  };
  return [said, ...results];
}

/** The instructions and the latest messages. */
function recent(prompt: Message[]): ChatMessage[] {
  const first = prompt.findIndex(({ role }) => role !== "system");
  const instructions = prompt.slice(0, first < 0 ? undefined : first).flatMap(messagesOf);
  const kept: ChatMessage[][] = [];
  let room = RECENT;
  let next = first < 0 ? 0 : prompt.length;
  while (first >= 0 && next > first && room > 0) {
    const messages = messagesOf(prompt[--next]!);
    room -= JSON.stringify(messages).length;
    kept.unshift(messages);
  }
  const dropped = first < 0 ? 0 : next - first;
  if (dropped) instructions.push({ role: "system", content: `[${dropped} earlier messages]` });
  return [...instructions, ...kept.flat()];
}

function record({ model, params }: Call, streamed: boolean) {
  const started = Date.now();
  const { prompt, tools, reasoning, maxOutputTokens } = params;
  const span = startSpan({
    name: model.modelId,
    type: "llm",
    input: () => recent(prompt),
    facts: {
      model: model.modelId,
      provider: model.provider,
      effort: reasoning,
      max_tokens: maxOutputTokens,
      messages: prompt.length,
      tools: tools?.length ?? 0,
      streamed,
    },
  });
  let spoken = false;
  let text = "";
  const calls: ToolCall[] = [];
  return {
    span,
    spoke() {
      if (spoken) return;
      spoken = true;
      span.add({ metrics: { time_to_first_token: (Date.now() - started) / 1000 } });
    },
    says(words: string) {
      text += words;
    },
    calls(call: { toolCallId: string; toolName: string; input: string }) {
      calls.push(callOf(call.toolCallId, call.toolName, call.input));
    },
    /** The provider can let another model answer than the one that was asked. */
    answeredBy(id: string | undefined) {
      if (id)
        span.add({ facts: { model: id, ...(id !== model.modelId && { asked: model.modelId }) } });
    },
    failed(error: unknown) {
      const aborted = params.abortSignal?.aborted;
      span.add({ error: aborted ? "aborted" : modelFailure(error) });
    },
    finished({ usage: { inputTokens, outputTokens }, finishReason }: Finish) {
      const input = inputTokens.total ?? 0;
      const output = outputTokens.total ?? 0;
      const reason = finishReason.unified;
      span.add({
        output: () => [
          {
            index: 0,
            finish_reason: reason,
            message: {
              role: "assistant",
              content: text || null,
              ...(calls.length && { tool_calls: calls }),
            },
          },
        ],
        facts: { finish_reason: reason },
        // Braintrust knows these names.
        metrics: {
          prompt_tokens: input,
          prompt_cached_tokens: inputTokens.cacheRead,
          prompt_cache_creation_tokens: inputTokens.cacheWrite,
          completion_tokens: output,
          completion_reasoning_tokens: outputTokens.reasoning,
          tokens: input + output,
        },
      });
    },
  };
}

const middleware: LanguageModelMiddleware = {
  specificationVersion: "v4",
  async wrapGenerate(call) {
    const seen = record(call, false);
    try {
      const result = await call.doGenerate();
      for (const part of result.content) {
        if (part.type === "text") seen.says(part.text);
        if (part.type === "tool-call") seen.calls(part);
      }
      seen.answeredBy(result.response?.modelId);
      seen.finished(result);
      return result;
    } catch (error) {
      seen.failed(error);
      throw error;
    } finally {
      seen.span.end();
    }
  },
  async wrapStream(call) {
    const seen = record(call, true);
    let result: Awaited<ReturnType<typeof call.doStream>>;
    try {
      result = await call.doStream();
    } catch (error) {
      seen.failed(error);
      seen.span.end();
      throw error;
    }
    return {
      ...result,
      stream: result.stream.pipeThrough(
        new TransformStream({
          transform(part, controller) {
            if (part.type.endsWith("-delta")) seen.spoke();
            if (part.type === "text-delta") seen.says(part.delta);
            if (part.type === "tool-call") {
              seen.spoke();
              seen.calls(part);
            }
            if (part.type === "response-metadata") seen.answeredBy(part.modelId);
            if (part.type === "error") seen.failed(part.error);
            if (part.type === "finish") seen.finished(part);
            controller.enqueue(part);
          },
          flush: () => seen.span.end(),
          // Nobody reads on, or the connection broke.
          cancel(reason) {
            seen.failed(reason);
            seen.span.end();
          },
        }),
      ),
    };
  },
};

/** The same model. What it is asked and what comes back is recorded. */
export const tracedModel = (model: LanguageModel): LanguageModel =>
  wrapLanguageModel({ model: model as Exclude<LanguageModel, string>, middleware });
