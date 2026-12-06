/**
 * The agent loop, on the Vercel AI SDK's tool loop (`streamText` with `stopWhen`).
 *
 * The SDK owns the conversation with the model: provider translation, streaming,
 * retries, tool input validation and the step loop. This file only adds what the
 * pipeline needs on top:
 *
 *  - a required finish tool whose validated input is the run's result;
 *  - a turn budget, and up to two reminders when the model stops without finishing;
 *  - tools run one at a time, because they share one sandbox;
 *  - a conversation that is closed when the run ends, so a later run can continue it;
 *  - an inbox, through which the requester's messages reach the agent while it works.
 *
 * The loop runs in the worker. Tools reach the sandbox through the sandbox port, so
 * model credentials never enter the place where repository code runs.
 */

import {
  experimental_createSteering as createSteering,
  isStepCount,
  jsonSchema,
  streamText,
  tool,
  type JSONSchema7,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type Experimental_Steering as Steering,
  type StopCondition,
  type ToolSet,
} from "ai";
import { z } from "zod";
import type { AgentRole } from "../domain";
import type { Effort } from "../ports/model";

export interface ToolOutput {
  content: string;
  isError?: boolean;
}

export interface AgentTool<Input = unknown> {
  name: string;
  description: string;
  schema: z.ZodType<Input>;
  /** One line for the progress stream, e.g. the command or the path. */
  describe(input: Input): string;
  run(input: Input): Promise<ToolOutput>;
}

/** The tool an agent calls to finish; its validated input is the run's result. */
export interface FinishTool<Result> {
  name: string;
  description: string;
  schema: z.ZodType<Result>;
}

export type AgentEvent =
  | { type: "message"; role: AgentRole; text: string }
  | { type: "tool"; role: AgentRole; tool: string; summary: string }
  /** A tool call ended. `output` is what the model was given back. */
  | {
      type: "tool_result";
      role: AgentRole;
      tool: string;
      durationMs: number;
      isError: boolean;
      output: string;
    };

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

export interface RunAgentOptions<Result> {
  role: AgentRole;
  model: LanguageModel;
  system: string;
  prompt: string;
  /**
   * An earlier conversation of the same agent (the `messages` of a previous run).
   * The run continues it: `prompt` becomes the next user message, so the agent
   * keeps everything it learned before.
   */
  history?: readonly ModelMessage[];
  tools: AgentTool[];
  finish: FinishTool<Result>;
  maxTurns: number;
  effort?: Effort;
  maxOutputTokens?: number;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  signal?: AbortSignal;
  /** Messages for the agent while it runs; see AgentInbox. */
  inbox?: AgentInbox;
  /**
   * Called after each step whose tool calls all have their results, with the whole
   * conversation so far: closed, so a later run could continue it as `history`.
   * For saving progress; a failure here is ignored.
   */
  onProgress?: (messages: ModelMessage[]) => void | Promise<void>;
}

export interface AgentRun<Result> {
  result: Result;
  /** Model calls made. */
  turns: number;
  usage: ModelUsage;
  /** The model that served the last turn. */
  model: string;
  /** The whole conversation, closed so that a later run can continue it. */
  messages: ModelMessage[];
  timing: AgentTiming;
}

/** Where a run's wall-clock time went: waiting for the model, or for its tools. */
export interface AgentTiming {
  totalMs: number;
  /** Time inside tool calls (commands in the sandbox, file reads and writes). */
  toolMs: number;
  /** The rest: model calls, from request to the last streamed token. */
  modelMs: number;
  toolCalls: number;
}

export class AgentError extends Error {
  constructor(
    readonly reason: "refusal" | "max_turns" | "no_result" | "aborted",
    message: string,
  ) {
    super(message);
    this.name = "AgentError";
  }
}

const MAX_NUDGES = 2;
/** API errors and streams that break mid-response are retried this many times. */
const MAX_RETRIES = 4;
const MAX_STREAM_RETRIES = 2;

const NUDGE_SUBMIT = "You have not submitted a result.";
const NUDGE_BUDGET = "You have used your turn budget.";
const NOT_RUN: ToolOutput = {
  content: "Not run: the result was already submitted.",
  isError: true,
};
const NOT_SUBMITTED: ToolOutput = {
  content:
    "Not submitted: the requester has just sent a message, which follows. Read it, act on it, then submit again.",
  isError: true,
};

/** True for the loop's own reminders, as opposed to a prompt that starts a run. */
export function isNudge(text: string): boolean {
  return text.startsWith(NUDGE_SUBMIT) || text.startsWith(NUDGE_BUDGET);
}

/**
 * JSON Schema keywords that providers' strict tool modes reject (Anthropic refuses
 * the request outright). They are left out of what the model sees; the full zod
 * schema still validates every input, so the bounds are enforced all the same.
 */
const STRICT_UNSUPPORTED = new Set([
  "$schema",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "uniqueItems",
  "default",
]);

export function toStrictSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toStrictSchema);
  if (schema === null || typeof schema !== "object") return schema;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (STRICT_UNSUPPORTED.has(key)) continue;
    // Property names are data, not keywords: keep every one of them.
    result[key] =
      key === "properties" && value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([name, sub]) => [name, toStrictSchema(sub)]),
          )
        : toStrictSchema(value);
  }
  return result;
}

/** A tool's input schema: the strict form for the model, the zod schema for validation. */
function inputSchema<T>(schema: z.ZodType<T>) {
  return jsonSchema<T>(toStrictSchema(z.toJSONSchema(schema)) as JSONSchema7, {
    validate: (value) => {
      const parsed = schema.safeParse(value);
      return parsed.success
        ? { success: true, value: parsed.data }
        : { success: false, error: new Error(formatIssues(parsed.error)) };
    },
  });
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

function userText(text: string): ModelMessage {
  return { role: "user", content: [{ type: "text", text }] };
}

function toModelOutput({ output }: { output: ToolOutput }) {
  return output.isError
    ? ({ type: "error-text", value: output.content } as const)
    : ({ type: "text", value: output.content } as const);
}

function addUsage(total: ModelUsage, usage: LanguageModelUsage): void {
  total.inputTokens += usage.inputTokens ?? 0;
  total.outputTokens += usage.outputTokens ?? 0;
  total.cachedInputTokens += usage.inputTokenDetails.cacheReadTokens ?? 0;
}

/**
 * Messages from outside for an agent that is running. A message is added to the
 * conversation at the agent's next step: after its current model call and tool
 * calls, never in the middle of a tool. It lands as a user message, and the agent
 * carries on from there; if it was about to finish, it keeps going instead.
 *
 * Built on the AI SDK's steering, which is experimental: this class is the only
 * place that uses it, so a change there is a change here.
 */
export class AgentInbox {
  private waiting: { text: string; settle: (delivered: boolean) => void }[] = [];
  private steering: Steering | null = null;
  private closed = false;

  /**
   * Resolves true once the model has the message, or false when the run ended
   * before its next step (the message is then the caller's to handle).
   */
  send(text: string): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    return new Promise((settle) => {
      const entry = { text, settle };
      this.waiting.push(entry);
      if (this.steering) this.forward(this.steering, entry);
    });
  }

  /** True while a message waits for the agent's next step. */
  get pending(): boolean {
    return this.waiting.length > 0;
  }

  /** A steering object for one model call, carrying whatever is still waiting. */
  open(): Steering {
    const steering = createSteering();
    this.steering = steering;
    for (const entry of this.waiting) this.forward(steering, entry);
    return steering;
  }

  /** The run is over: whatever was not delivered is returned undelivered. */
  close(): void {
    this.closed = true;
    this.steering = null;
    for (const entry of this.waiting) entry.settle(false);
    this.waiting = [];
  }

  private forward(steering: Steering, entry: (typeof this.waiting)[number]): void {
    void steering.steer(wrapMessage(entry.text)).then((outcome) => {
      // Not delivered by this call: it stays waiting for the next one, if any.
      if (outcome.type !== "delivered" || !this.waiting.includes(entry)) return;
      this.waiting = this.waiting.filter((other) => other !== entry);
      entry.settle(true);
    });
  }
}

const STEER_PREFIX = "The requester sent this message while you were working:";

/** True for a message that reached the agent through its inbox. */
export function isInboxMessage(text: string): boolean {
  return text.startsWith(STEER_PREFIX);
}

function wrapMessage(text: string): string {
  return `${STEER_PREFIX}\n\n<message>\n${text}\n</message>\n\nTake it into account from here on. If it changes what you are doing, change course; if it asks a question, answer it in your summary when you submit.`;
}

export async function runAgent<Result>(
  options: RunAgentOptions<Result>,
): Promise<AgentRun<Result>> {
  const { role, finish } = options;
  const messages: ModelMessage[] = [...(options.history ?? []), userText(options.prompt)];
  const usage: ModelUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  let submitted: { result: Result } | undefined;
  const runStarted = Date.now();
  let toolMs = 0;
  let toolCalls = 0;
  const timing = (): AgentTiming => {
    const totalMs = Date.now() - runStarted;
    return { totalMs, toolMs, modelMs: Math.max(0, totalMs - toolMs), toolCalls };
  };

  const tools: ToolSet = {};
  for (const agentTool of options.tools) {
    tools[agentTool.name] = tool({
      description: agentTool.description,
      inputSchema: inputSchema(agentTool.schema),
      strict: true,
      async execute(input: unknown): Promise<ToolOutput> {
        if (submitted) return NOT_RUN;
        await options.onEvent?.({
          type: "tool",
          role,
          tool: agentTool.name,
          summary: agentTool.describe(input),
        });
        const started = Date.now();
        let output: ToolOutput;
        try {
          output = await agentTool.run(input);
        } catch (error) {
          output = { content: `Tool failed: ${errorMessage(error)}`, isError: true };
        }
        const durationMs = Date.now() - started;
        toolMs += durationMs;
        toolCalls += 1;
        await options.onEvent?.({
          type: "tool_result",
          role,
          tool: agentTool.name,
          durationMs,
          isError: output.isError === true,
          output: output.content,
        });
        return output;
      },
      toModelOutput,
    });
  }
  tools[finish.name] = tool({
    description: finish.description,
    inputSchema: inputSchema(finish.schema),
    strict: true,
    // The SDK validates the input against the schema first; an invalid submission
    // goes back to the model as an error and the loop carries on.
    async execute(input: Result): Promise<ToolOutput> {
      if (submitted) return NOT_RUN;
      // A message from the requester is about to arrive: read it before finishing.
      if (options.inbox?.pending) return NOT_SUBMITTED;
      submitted = { result: input };
      return { content: "Submitted." };
    },
    toModelOutput,
  });
  const finished: StopCondition<ToolSet> = () => submitted !== undefined;

  let turns = 0;
  let budget = options.maxTurns;
  let nudges = 0;

  try {
    for (;;) {
      if (options.signal?.aborted) throw new AgentError("aborted", "The run was cancelled.");

      // Steps of this call, as they end; the loop adds them to `messages` below.
      const progress: ModelMessage[] = [];
      const result = streamText({
        model: options.model,
        instructions: options.system,
        messages,
        tools,
        stopWhen: [finished, isStepCount(budget)],
        // The tools share one sandbox: a write must land before the next read.
        toolCallConcurrency: 1,
        maxRetries: MAX_RETRIES,
        streamRetries: MAX_STREAM_RETRIES,
        ...(options.effort ? { reasoning: options.effort } : {}),
        ...(options.maxOutputTokens ? { maxOutputTokens: options.maxOutputTokens } : {}),
        ...(options.signal ? { abortSignal: options.signal } : {}),
        ...(options.inbox ? { experimental_steering: options.inbox.open() } : {}),
        ...(options.onProgress
          ? {
              onStepEnd: async (step: {
                experimental_steeringMessages?: ModelMessage[];
                response: { messages: ModelMessage[] };
              }) => {
                progress.push(
                  ...(step.experimental_steeringMessages ?? []),
                  ...step.response.messages,
                );
                // Only a step that ends on tool results leaves a conversation that
                // can be continued; one that ends in plain text is about to be nudged.
                if (progress.at(-1)?.role !== "tool" || submitted) return;
                try {
                  await options.onProgress?.([...messages, ...progress]);
                } catch {
                  // Saving progress must never stop the work.
                }
              },
            }
          : {}),
      });

      // Text is reported when each block ends, which is before the tool calls that
      // follow it run, so the progress stream reads in order.
      const text = new Map<string, string>();
      for await (const part of result.stream) {
        if (part.type === "text-delta") {
          text.set(part.id, (text.get(part.id) ?? "") + part.text);
        } else if (part.type === "text-end") {
          const block = text.get(part.id)?.trim();
          text.delete(part.id);
          if (block) await options.onEvent?.({ type: "message", role, text: block });
        } else if (part.type === "error") {
          throw part.error;
        } else if (part.type === "abort") {
          throw new AgentError("aborted", "The run was cancelled.");
        }
      }

      const steps = await result.steps;
      turns += steps.length;
      budget -= steps.length;
      addUsage(usage, await result.totalUsage);
      const response = await result.response;
      // With the finish tool's result included, the conversation is closed: every
      // tool call has its result, and a later run can append its prompt. Messages
      // from the inbox are part of it, before the step that first saw them.
      for (const step of steps) {
        messages.push(...(step.experimental_steeringMessages ?? []), ...step.response.messages);
      }

      if (submitted) {
        return {
          result: submitted.result,
          turns,
          usage,
          model: response.modelId,
          messages,
          timing: timing(),
        };
      }

      if ((await result.finishReason) === "content-filter") {
        throw new AgentError("refusal", `The model declined to continue as ${role}.`);
      }
      const outOfTurns = budget <= 0;
      if (nudges >= MAX_NUDGES) {
        throw new AgentError(
          outOfTurns ? "max_turns" : "no_result",
          `The ${role} did not submit a result within its turn budget.`,
        );
      }
      // Remind the model, a bounded number of times. Past the budget, each
      // reminder buys exactly one more turn.
      nudges++;
      if (outOfTurns) budget = 1;
      messages.push(
        userText(
          outOfTurns
            ? `${NUDGE_BUDGET} Stop working and call \`${finish.name}\` now with the state of the work as it is.`
            : `${NUDGE_SUBMIT} When your work is complete, call the \`${finish.name}\` tool; that is the only way to finish.`,
        ),
      );
    }
  } catch (error) {
    if (options.signal?.aborted && !(error instanceof AgentError)) {
      throw new AgentError("aborted", "The run was cancelled.");
    }
    throw error;
  } finally {
    options.inbox?.close();
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
