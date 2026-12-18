import {
  AgentError,
  toStrictSchema,
  type AgentRun,
  type AgentEvent,
  SUBMIT_REMINDER,
  type ModelUsage,
  type RunAgentOptions,
} from "../loop";
import { runAgentLoop, type AgentTool as PiTool } from "@earendil-works/pi-agent-core";
import { contentText, type UserMessage } from "@earendil-works/pi-ai";
import { jsonSchema, tool, type JSONSchema7, type ModelMessage, type ToolSet } from "ai";
import { z } from "zod";
import { estimateContext, measuredContext } from "./context";
import { compactHistory } from "./compact";
import { ContextOverflow, descriptor, request } from "./model";

const user = (content: string): UserMessage => ({ role: "user", content, timestamp: Date.now() });
const result = (text: string, isError = false) => ({
  content: [{ type: "text" as const, text }],
  details: null,
  isError,
});

/** Only this run's factory-supplied functions are callable. Never register a
 * Pi builtin, even if its name happens to match a factory tool. */
export async function run<Result>(options: RunAgentOptions<Result>): Promise<AgentRun<Result>> {
  const { role, finish, inbox, signal } = options;
  const started = Date.now();
  const usage: ModelUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  const messages: ModelMessage[] = [...(options.history ?? [])];
  const declarations: ToolSet = Object.create(null) as ToolSet;
  let submitted: { value: Result } | undefined;
  let turns = 0;
  let retriedUnexpectedFailure = false;
  let toolCalls = 0;
  let toolMs = 0;
  let model = "";
  let reminders = 0;
  let reminder: string | undefined;
  const pending: ((delivered: boolean) => void)[] = [];
  // Pi turns errors thrown by execute into tool results. Re-throw the safe
  // error at the next SDK event before another tool or model call can run.
  let reportingFailure: AgentError | undefined;
  const report = async (event: AgentEvent) => {
    try {
      await options.onEvent?.(event);
    } catch {
      reportingFailure = new AgentError("no_result", "Could not record tool activity.");
      throw reportingFailure;
    }
  };
  const tools: PiTool[] = [...options.tools, finish].map((definition) => {
    const { name, description, schema } = definition;
    declarations[name] = tool({
      description,
      strict: true,
      inputSchema: jsonSchema(toStrictSchema(z.toJSONSchema(schema)) as JSONSchema7),
    });
    return {
      name,
      label: name,
      description,
      parameters: toStrictSchema(z.toJSONSchema(schema, { io: "input" })) as object,
      // Pi can coerce inputs. Enforce the original schema before coercion,
      // returning field names without copying invalid values into errors.
      prepareArguments(input) {
        const validation = schema.safeParse(input);
        if (!validation.success) {
          const fields = validation.error.issues
            .slice(0, 6)
            .map((issue) => issue.path.join(".") || "(root)")
            .join(", ");
          throw new Error(`Invalid arguments at ${fields}. Check the tool schema.`);
        }
        return input;
      },
      async execute(_id, input) {
        signal?.throwIfAborted();
        if (submitted) return result("Already submitted.", true);
        if (!("run" in definition)) {
          if (inbox?.pending)
            return result("Read the pending requester message before submitting.", true);
          submitted = { value: finish.schema.parse(input) };
          return { ...result("Submitted."), terminate: true };
        }
        const parsed = definition.schema.parse(input);
        await report({ type: "tool", role, tool: name, summary: definition.describe(parsed) });
        signal?.throwIfAborted();
        try {
          const output = await definition.run(parsed, signal);
          return result(output.content, output.isError);
        } catch {
          return result("The sandbox operation failed.", true);
        }
      },
    };
  });
  let context: ReturnType<typeof estimateContext> | undefined;
  let counted = 0;
  const prepare = async (overflow = false) => {
    const before = estimateContext(options, declarations, messages.slice(counted), context);
    const compacted = await compactHistory(options, messages, usage, before, overflow);
    const current = compacted ? estimateContext(options, declarations, messages) : before;
    await options.onContext?.(current);
    return { current, compacted };
  };
  try {
    signal?.throwIfAborted();
    await runAgentLoop(
      [user(options.prompt)],
      { messages: [], tools },
      {
        model: descriptor,
        toolExecution: "sequential",
        convertToLlm: (history) =>
          history.filter(
            (m) =>
              m.role === "user" ||
              m.role === "assistant" ||
              m.role === "toolResult" ||
              m.role === "system",
          ),
        getSteeringMessages: async () =>
          (inbox?.takeMessages() ?? []).map((entry) => {
            pending.push(entry.settle);
            return user(entry.text);
          }),
        prepareNextTurn() {
          if (!reminder) return;
          const text = reminder;
          reminder = undefined;
          return { messages: [user(text)] };
        },
        async beforeToolCall({ assistantMessage }) {
          const calls = assistantMessage.content.filter((p) => p.type === "toolCall");
          if (calls.length > 1 && calls.some((c) => c.name === finish.name)) {
            return { block: true, reason: "Nothing ran. Submit separately from all other calls." };
          }
          return undefined;
        },
        async finishTurn({ message, toolResults }) {
          signal?.throwIfAborted();
          model = message.model;
          if (toolResults.length) {
            messages.push({
              role: "tool",
              content: toolResults.map((t) => ({
                type: "tool-result",
                toolCallId: t.toolCallId,
                toolName: t.toolName,
                output: { type: t.isError ? "error-text" : "text", value: contentText(t.content) },
              })),
            });
          }
          if (submitted) return { action: "end" };
          if (toolResults.length) {
            try {
              await options.onProgress?.([...messages]);
            } catch {
              /* best effort */
            }
          }
          const exhausted = turns >= options.maxTurns;
          if (!exhausted && (toolResults.length || inbox?.pending)) return undefined;
          if (exhausted || reminders++ >= 2) {
            throw new AgentError(
              exhausted ? "max_turns" : "no_result",
              `The ${role} did not submit a result within its turn budget.`,
            );
          }
          reminder = `${SUBMIT_REMINDER} Call ${finish.name} alone to finish.`;
          return { action: "continue" };
        },
      },
      async (event) => {
        if (reportingFailure) throw reportingFailure;
        if (event.type !== "message_end") return;
        const { message } = event;
        if (message.role === "user") {
          messages.push({ role: "user", content: contentText(message.content) });
        } else if (
          message.role === "toolResult" &&
          message.toolName !== finish.name &&
          message.durationMs !== undefined
        ) {
          // Pi supplies elapsed time only for calls that actually ran.
          signal?.throwIfAborted();
          toolMs += message.durationMs;
          toolCalls++;
          await report({
            type: "tool_result",
            role,
            tool: message.toolName,
            durationMs: message.durationMs,
            isError: message.isError,
            output: contentText(message.content),
          });
        }
      },
      signal,
      async () => {
        signal?.throwIfAborted();
        // The durable transcript retains provider-native metadata. Pi's transient
        // messages are only needed for turn scheduling, validation and dispatch.
        let { current } = await prepare();
        turns++;
        const send = () => request(options, options.system, messages, usage, declarations);
        const response = await send().catch(async (error: unknown) => {
          // Dispatch hasn't begun. Retry only the failed model call, never
          // the whole loop, which could repeat completed sandbox operations.
          signal?.throwIfAborted();
          if (turns >= options.maxTurns) throw error;
          if (error instanceof ContextOverflow) {
            const retry = await prepare(true);
            if (!retry.compacted) throw error;
            current = retry.current;
          } else {
            if (error instanceof AgentError || retriedUnexpectedFailure) throw error;
            retriedUnexpectedFailure = true;
          }
          turns++;
          return send();
        });
        const { usage: step } = await response.result();
        const input = step.input + step.cacheRead;
        if (input > 0) {
          context = measuredContext(current, input, step.output);
          counted = messages.length;
          await options.onContext?.(context);
        } else {
          context = undefined;
          counted = 0;
        }
        for (const settle of pending.splice(0)) settle(true);
        return response;
      },
    );
    signal?.throwIfAborted();
    if (!submitted) throw new AgentError("no_result", "The agent stopped without a submission.");
    const totalMs = Date.now() - started;
    return {
      result: submitted.value,
      messages,
      usage,
      turns,
      model,
      timing: { totalMs, toolMs, toolCalls, modelMs: Math.max(0, totalMs - toolMs) },
    };
  } catch (error) {
    if (signal?.aborted) throw new AgentError("aborted", "The run was cancelled.");
    if (error instanceof AgentError) throw error;
    throw new AgentError("no_result", "The Pi runtime could not complete the model turn.");
  } finally {
    for (const settle of pending) settle(false);
    inbox?.close();
  }
}
