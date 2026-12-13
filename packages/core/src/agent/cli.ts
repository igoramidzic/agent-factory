/**
 * The agent as a command-line program inside the sandbox: Antigravity CLI, Claude
 * Code, or any other coding agent that takes a prompt and works on the directory
 * it is started in.
 *
 * Where ./loop.ts runs the model loop in the worker and reaches into the sandbox
 * one tool call at a time, here the whole agent lives in the container and the
 * worker only starts it, watches its output and collects what it produced:
 *
 *  - the brief (system prompt, task, how to finish) is written to a file in the
 *    sandbox and handed to the CLI as its prompt;
 *  - the CLI's event stream becomes the same progress events the loop reports;
 *  - the result is a JSON file the agent is told to write, validated against the
 *    same schema a tool call would be; an agent that stops without one is asked
 *    again, a bounded number of times;
 *  - a message from the requester stops the invocation in flight and starts the
 *    next one with the message, in the same conversation when the CLI can resume.
 *
 * Nothing here knows a particular CLI: a preset is a command line, a way to
 * resume, and which of the output formats below it prints.
 */

import { z } from "zod";
import type { AgentRole } from "../domain";
import type { ExecResult, Sandbox } from "../ports/sandbox";
import { shellQuote } from "../pipeline/shell";
import {
  AgentError,
  type AgentEvent,
  type AgentTiming,
  type FinishTool,
  type ModelUsage,
} from "./loop";

export const CLI_OUTPUT_FORMATS = ["antigravity", "claude", "text"] as const;
export type CliOutputFormat = (typeof CLI_OUTPUT_FORMATS)[number];

export interface CliAgentConfig {
  /** What to call it in messages, e.g. `Antigravity CLI`. */
  name: string;
  /**
   * The shell command that starts a conversation, run in the repository. It reads
   * its prompt from the file named by `AF_PROMPT_FILE`; `AF_MODEL` holds the model
   * to use, when one is configured, and `AF_ROLE` is `author` or `reviewer`.
   */
  command: string;
  /**
   * The command that continues the conversation whose id is in `AF_SESSION`.
   * Absent: every invocation starts cold, with the whole brief.
   */
  resumeCommand?: string | undefined;
  format: CliOutputFormat;
  /** Exits 0 in a sandbox that can run the agent, e.g. `command -v agy`. */
  check?: string | undefined;
  model?: string | undefined;
  /** The reviewer's model, when it should differ from the author's. */
  reviewerModel?: string | undefined;
  /** Environment for the agent's command and nothing else: what its model access needs. */
  env: Record<string, string>;
  /** One invocation is stopped after this long. */
  timeoutMs: number;
  /** Run the command under a pseudo-terminal, for a CLI that stays silent without one. */
  pty: boolean;
}

export type CliAgentPreset = Pick<
  CliAgentConfig,
  "name" | "command" | "resumeCommand" | "format" | "check"
>;

const MODEL_FLAG = '${AF_MODEL:+--model "$AF_MODEL"}';

/**
 * The command lines of the CLIs known here. `antigravity` follows the headless
 * mode documented at antigravity.google/docs/cli/headless (flags and event stream
 * checked against agy 1.5.29, as root, without a terminal). Anything else is a
 * `custom` command in the worker's configuration.
 */
export const CLI_AGENT_PRESETS: Record<"antigravity" | "claude", CliAgentPreset> = {
  antigravity: {
    name: "Antigravity CLI",
    command: `agy -p "$(cat "$AF_PROMPT_FILE")" --dangerously-skip-permissions --output-format stream-json ${MODEL_FLAG}`,
    resumeCommand: `agy -p "$(cat "$AF_PROMPT_FILE")" --conversation "$AF_SESSION" --dangerously-skip-permissions --output-format stream-json ${MODEL_FLAG}`,
    format: "antigravity",
    check: "command -v agy",
  },
  claude: {
    name: "Claude Code",
    // IS_SANDBOX: the CLI refuses to skip permission prompts as root outside one.
    command: `IS_SANDBOX=1 claude -p "$(cat "$AF_PROMPT_FILE")" --dangerously-skip-permissions --output-format stream-json --verbose ${MODEL_FLAG}`,
    resumeCommand: `IS_SANDBOX=1 claude -p "$(cat "$AF_PROMPT_FILE")" --resume "$AF_SESSION" --dangerously-skip-permissions --output-format stream-json --verbose ${MODEL_FLAG}`,
    format: "claude",
    check: "command -v claude",
  },
};

// ---------------------------------------------------------------------------
// Messages for an agent that is running
// ---------------------------------------------------------------------------

/**
 * The requester's messages for an agent CLI at work. A CLI has no way to take a
 * message mid-run, so one that arrives stops the invocation in flight; the next
 * invocation starts with it.
 */
export class CliInbox {
  private waiting: { text: string; settle: (delivered: boolean) => void }[] = [];
  private closed = false;
  /** Set by the runner while an invocation is in flight. */
  onArrival: (() => void) | null = null;

  /**
   * Resolves true once an invocation has been started with the message, or false
   * when the run ended first (the message is then the caller's to handle).
   */
  send(text: string): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    return new Promise((settle) => {
      this.waiting.push({ text, settle });
      this.onArrival?.();
    });
  }

  get pending(): boolean {
    return this.waiting.length > 0;
  }

  /** The waiting messages, now the runner's to deliver. */
  take(): { text: string; delivered: () => void }[] {
    const taken = this.waiting;
    this.waiting = [];
    return taken.map((entry) => ({ text: entry.text, delivered: () => entry.settle(true) }));
  }

  close(): void {
    this.closed = true;
    this.onArrival = null;
    for (const entry of this.waiting) entry.settle(false);
    this.waiting = [];
  }
}

// ---------------------------------------------------------------------------
// Output: a CLI's event stream, as the pipeline's progress events
// ---------------------------------------------------------------------------

export interface CliOutputSummary {
  /** The agent's last words: its final response, or the end of what it printed. */
  text: string;
  /** The id to resume the conversation with, when the CLI reported one. */
  session: string | null;
  usage: ModelUsage;
  turns: number;
  model: string | null;
  toolMs: number;
  toolCalls: number;
  /** Why the CLI says the run failed, when it said. */
  error: string | null;
}

export interface CliOutputParser {
  feed(chunk: string): void;
  /** Call once the command has ended: flushes what is buffered. */
  end(): CliOutputSummary;
}

const MAX_TEXT = 20_000;
// CSI and OSC sequences a CLI prints when it believes it has a terminal.
const ANSI = new RegExp(
  `${String.fromCharCode(27)}(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^${String.fromCharCode(7)}]*${String.fromCharCode(7)})`,
  "g",
);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function plainText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) {
    return value
      .map((part) => asString(asRecord(part)?.["text"]) ?? (typeof part === "string" ? part : ""))
      .filter(Boolean)
      .join("\n");
  }
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/** What a CLI says when it could not sign in: the commonest first-run failure. */
const CREDENTIALS =
  /authenticat|api[ _-]?key|credential|not logged in|log ?in required|unauthori[sz]ed|permission_denied|\b40[13]\b/i;

/** One line saying what a tool call is about: its command, path or query. */
export function summarizeToolInput(input: unknown): string {
  const params = asRecord(input);
  if (!params) return typeof input === "string" ? firstLine(input) : "";
  for (const key of [
    "command",
    "cmd",
    "file_path",
    "path",
    "filename",
    "pattern",
    "query",
    "url",
    "description",
  ]) {
    const value = asString(params[key]);
    if (value) return firstLine(value);
  }
  const json = JSON.stringify(params);
  return json === "{}" ? "" : firstLine(json);
}

function firstLine(text: string): string {
  return (text.split("\n")[0] ?? "").slice(0, 200);
}

export function createCliOutputParser(
  format: CliOutputFormat,
  role: AgentRole,
  emit: (event: AgentEvent) => void,
): CliOutputParser {
  const summary: CliOutputSummary = {
    text: "",
    session: null,
    usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
    turns: 0,
    model: null,
    toolMs: 0,
    toolCalls: 0,
    error: null,
  };
  let buffer = "";
  /** Everything said, for a CLI that never names its final response. */
  let said = "";
  let finalResponse: string | null = null;

  const say = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    said = `${said}${said ? "\n\n" : ""}${trimmed}`.slice(-MAX_TEXT);
    emit({ type: "message", role, text: trimmed });
  };
  const toolStarted = (tool: string, input: unknown) => {
    emit({ type: "tool", role, tool, summary: summarizeToolInput(input) });
  };
  const toolFinished = (tool: string, durationMs: number, isError: boolean, output: string) => {
    summary.toolMs += durationMs;
    summary.toolCalls += 1;
    emit({ type: "tool_result", role, tool, durationMs, isError, output });
  };
  const addUsage = (usage: unknown, cachedKey: string) => {
    const record = asRecord(usage);
    if (!record) return;
    summary.usage = {
      inputTokens: asNumber(record["input_tokens"]),
      outputTokens: asNumber(record["output_tokens"]),
      cachedInputTokens: asNumber(record[cachedKey]),
    };
  };

  // --- Antigravity: `init`, then `step_update` events, then one `result`. ---
  const steps = new Map<number, { text: string; tool: string | null; done: boolean }>();
  let openStep: number | null = null;
  const closeStep = (index: number | null) => {
    const step = index === null ? undefined : steps.get(index);
    if (!step || step.done) return;
    step.done = true;
    if (!step.tool) say(step.text);
  };
  const antigravity = (event: Record<string, unknown>) => {
    const kind = event["event"];
    if (kind === "init") {
      summary.model = asString(asRecord(event["init"])?.["model"]) ?? summary.model;
      summary.session = asString(event["conversation_id"]) ?? summary.session;
      return;
    }
    if (kind === "step_update") {
      const update = asRecord(event["step_update"]);
      if (!update) return;
      summary.session = asString(update["conversation_id"]) ?? summary.session;
      const index = asNumber(update["step_index"]);
      if (openStep !== null && openStep !== index) closeStep(openStep);
      openStep = index;
      const info = asRecord(update["tool_info"]);
      const toolName =
        asString(update["tool_name"]) ??
        asString(info?.["name"]) ??
        (update["step_type"] === "tool" ? "tool" : null);
      let step = steps.get(index);
      if (!step) {
        step = { text: "", tool: toolName, done: false };
        steps.set(index, step);
        if (toolName) toolStarted(toolName, info?.["parameters"]);
      }
      step.text += typeof update["text_delta"] === "string" ? update["text_delta"] : "";
      if (update["state"] === "DONE" && !step.done) {
        if (step.tool) {
          step.done = true;
          const error = asRecord(info?.["error"]);
          toolFinished(
            step.tool,
            Math.round(asNumber(update["duration_seconds"]) * 1000),
            error !== null,
            error ? (asString(error["message"]) ?? "failed") : plainText(info?.["output"]),
          );
        } else {
          closeStep(index);
        }
      }
      return;
    }
    if (kind === "result") {
      closeStep(openStep);
      const result = asRecord(event["result"]);
      if (!result) return;
      summary.session = asString(result["conversation_id"]) ?? summary.session;
      summary.turns = asNumber(result["num_turns"]);
      addUsage(result["usage"], "cache_read_tokens");
      finalResponse = asString(result["response"]);
      const status = asString(result["status"]);
      if (status && status !== "SUCCESS") {
        summary.error = asString(result["error"]) ?? `the run ended as ${status}`;
      }
    }
  };

  // --- Claude Code: `system`, `assistant` and `user` messages, then `result`. ---
  const calls = new Map<string, { tool: string; started: number }>();
  const claude = (event: Record<string, unknown>) => {
    const kind = event["type"];
    summary.session = asString(event["session_id"]) ?? summary.session;
    if (kind === "system") {
      summary.model = asString(event["model"]) ?? summary.model;
      return;
    }
    const content = asRecord(event["message"])?.["content"];
    if (kind === "assistant" && Array.isArray(content)) {
      for (const part of content) {
        const block = asRecord(part);
        if (block?.["type"] === "text") say(plainText(block["text"]));
        if (block?.["type"] === "tool_use") {
          const tool = asString(block["name"]) ?? "tool";
          const id = asString(block["id"]);
          if (id) calls.set(id, { tool, started: Date.now() });
          toolStarted(tool, block["input"]);
        }
      }
      return;
    }
    if (kind === "user" && Array.isArray(content)) {
      for (const part of content) {
        const block = asRecord(part);
        if (block?.["type"] !== "tool_result") continue;
        const call = calls.get(asString(block["tool_use_id"]) ?? "");
        if (!call) continue;
        calls.delete(asString(block["tool_use_id"]) ?? "");
        toolFinished(
          call.tool,
          Date.now() - call.started,
          block["is_error"] === true,
          plainText(block["content"]),
        );
      }
      return;
    }
    if (kind === "result") {
      summary.turns = asNumber(event["num_turns"]);
      addUsage(event["usage"], "cache_read_input_tokens");
      finalResponse = asString(event["result"]);
      if (event["is_error"] === true) {
        summary.error = finalResponse ?? asString(event["subtype"]) ?? "the run failed";
      }
    }
  };

  const line = (raw: string) => {
    const text = raw.replace(ANSI, "").replace(/\r$/, "");
    if (!text.trim()) return;
    if (format === "text") return say(text);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not part of the stream: a notice the CLI printed between events.
      return say(text);
    }
    const event = asRecord(parsed);
    if (!event) return;
    if (format === "antigravity") antigravity(event);
    else claude(event);
  };

  return {
    feed(chunk) {
      buffer += chunk;
      if (format === "text") {
        // Whole lines of one chunk are one thing said, not one event per line.
        const cut = buffer.lastIndexOf("\n");
        if (cut < 0) return;
        say(buffer.slice(0, cut).replace(ANSI, "").replace(/\r/g, ""));
        buffer = buffer.slice(cut + 1);
        return;
      }
      for (;;) {
        const cut = buffer.indexOf("\n");
        if (cut < 0) return;
        line(buffer.slice(0, cut));
        buffer = buffer.slice(cut + 1);
      }
    },
    end() {
      line(buffer);
      buffer = "";
      closeStep(openStep);
      summary.text = (finalResponse ?? said).slice(-MAX_TEXT);
      return summary;
    },
  };
}

// ---------------------------------------------------------------------------
// The result file
// ---------------------------------------------------------------------------

/** How the brief tells an agent to hand in its result, in place of a tool call. */
export function describeResultFile<Result>(finish: FinishTool<Result>, file: string): string {
  const schema = JSON.stringify(z.toJSONSchema(finish.schema), null, 2);
  return [
    "How to finish",
    `You have no \`${finish.name}\` tool here. Wherever these instructions say to call \`${finish.name}\`, finish instead by writing its input as one JSON object to this file, which is outside the repository:`,
    "",
    `    ${file}`,
    "",
    `What \`${finish.name}\` takes:`,
    finish.description,
    "",
    "The file must be valid JSON matching this schema, with every field present (use null or an empty list where you have nothing to say):",
    schema,
    "",
    "Write the file last, when everything else is done, and write nothing else to that directory. The work counts as finished only once the file exists and is valid. Then stop: say in a sentence that you are done.",
  ].join("\n");
}

/** The JSON object in a piece of text: a fenced block, or the outermost braces. */
export function extractJson(text: string): unknown {
  const fenced = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].at(-1)?.[1];
  const candidates = [text.trim(), fenced?.trim()];
  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  if (open >= 0 && close > open) candidates.push(text.slice(open, close + 1));
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed !== null && typeof parsed === "object") return parsed;
    } catch {
      // Try the next reading of the text.
    }
  }
  return undefined;
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

export interface RunCliAgentOptions<Result> {
  role: AgentRole;
  cli: CliAgentConfig;
  sandbox: Sandbox;
  system: string;
  prompt: string;
  finish: FinishTool<Result>;
  /** Fills in what a hand-written result may leave out, before it is validated. */
  normalize?: (raw: unknown) => unknown;
  /** A result made from the agent's last words, for a run that never wrote one. */
  fallback?: (text: string) => Result;
  /** Overrides the configured model for this run. */
  model?: string | undefined;
  /** An earlier conversation in this same sandbox to continue. */
  session?: string | null;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  signal?: AbortSignal;
  inbox?: CliInbox;
}

export interface CliAgentRun<Result> {
  result: Result;
  /** Model calls, as far as the CLI reported them. */
  turns: number;
  usage: ModelUsage;
  model: string;
  timing: AgentTiming;
  /** The conversation to continue in a later run in the same sandbox. */
  session: string | null;
}

const MAX_NUDGES = 2;
/** A prompt longer than this is handed over as a file to read: one argument holds 128 KiB. */
const MAX_INLINE_PROMPT_BYTES = 96_000;
const STEER = "steer";

function tail(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `[...] ${trimmed.slice(-max)}`;
}

function quoteMessages(messages: readonly string[]): string {
  return messages.map((message) => `<message>\n${message}\n</message>`).join("\n");
}

export async function runCliAgent<Result>(
  options: RunCliAgentOptions<Result>,
): Promise<CliAgentRun<Result>> {
  const { role, cli, sandbox, finish, inbox } = options;
  const aborted = () => new AgentError("aborted", "The run was cancelled.");
  if (options.signal?.aborted) throw aborted();

  const made = await sandbox.exec("mktemp -d /tmp/af-agent.XXXXXXXX");
  const dir = made.stdout.trim();
  if (made.exitCode !== 0 || !dir) {
    throw new Error(`Could not prepare the agent's files: ${tail(made.stderr, 500)}`);
  }
  const briefFile = `${dir}/brief.md`;
  const promptFile = `${dir}/prompt.txt`;
  const resultFile = `${dir}/result.json`;
  const brief = [options.system, options.prompt, describeResultFile(finish, resultFile)].join(
    "\n\n---\n\n",
  );
  await sandbox.writeFile(briefFile, brief);
  const readBrief = `Read the file ${briefFile} from start to end (in parts, if your tool shows only part of a long file) and do exactly what it says. It is your complete brief for this task, including how to finish.`;
  const inlineBrief = Buffer.byteLength(brief) <= MAX_INLINE_PROMPT_BYTES ? brief : readBrief;

  const model = options.model ?? (role === "reviewer" ? cli.reviewerModel : undefined) ?? cli.model;
  const usage: ModelUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  let turns = 0;
  let toolMs = 0;
  let toolCalls = 0;
  let reportedModel: string | null = null;
  const started = Date.now();

  // Progress events are reported in order, however fast the CLI prints them.
  let reporting: Promise<void> = Promise.resolve();
  const emit = (event: AgentEvent) => {
    reporting = reporting.then(() => options.onEvent?.(event)).catch(() => undefined);
  };

  let session = options.session && cli.resumeCommand ? options.session : null;
  let prompt = inlineBrief;
  let nudges = 0;

  /** Start one invocation and wait for it. `steered`: a message cut it short. */
  const invoke = async (): Promise<{
    exec: ExecResult;
    output: CliOutputSummary;
    steered: boolean;
  }> => {
    // The prompt travels as one command-line argument, which has a size limit. A
    // longer one (a long brief plus the requester's messages) is read from a file.
    if (Buffer.byteLength(prompt) > MAX_INLINE_PROMPT_BYTES) {
      const messageFile = `${dir}/message-${turns + 1}.md`;
      await sandbox.writeFile(messageFile, prompt);
      prompt = `Read the file ${messageFile} from start to end (in parts, if your tool shows only part of a long file) and do exactly what it says.`;
    }
    await sandbox.writeFile(promptFile, prompt);
    await sandbox.exec(`rm -f ${shellQuote(resultFile)}`);
    const resuming = session !== null && cli.resumeCommand !== undefined;
    const command = resuming ? (cli.resumeCommand ?? cli.command) : cli.command;
    const parser = createCliOutputParser(cli.format, role, emit);
    let streamed = false;
    const controller = new AbortController();
    const onAbort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (inbox) {
      inbox.onArrival = () => controller.abort(STEER);
      if (inbox.pending) controller.abort(STEER);
    }
    try {
      const exec = await sandbox.exec(
        cli.pty ? `script -qfec ${shellQuote(command)} /dev/null` : command,
        {
          env: {
            ...cli.env,
            AF_PROMPT_FILE: promptFile,
            AF_RESULT_FILE: resultFile,
            AF_ROLE: role,
            ...(model ? { AF_MODEL: model } : {}),
            ...(resuming && session ? { AF_SESSION: session } : {}),
          },
          timeoutMs: cli.timeoutMs,
          signal: controller.signal,
          onOutput: (chunk, stream) => {
            if (stream !== "stdout") return;
            streamed = true;
            parser.feed(chunk);
          },
        },
      );
      // A sandbox provider that cannot stream (Fly Machines) hands the output over at the end.
      if (!streamed && exec.stdout) parser.feed(exec.stdout);
      const output = parser.end();
      await reporting;
      return {
        exec,
        output,
        steered: controller.signal.aborted && controller.signal.reason === STEER,
      };
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      if (inbox) inbox.onArrival = null;
    }
  };

  /** The result file, validated; or what is wrong with it. */
  const readResult = async (): Promise<{ result: Result } | { problem: string }> => {
    const present = await sandbox.exec(`test -s ${shellQuote(resultFile)}`);
    if (present.exitCode !== 0) return { problem: "the file does not exist or is empty" };
    const raw = extractJson(new TextDecoder().decode(await sandbox.readFile(resultFile)));
    if (raw === undefined) return { problem: "the file is not valid JSON" };
    const parsed = finish.schema.safeParse(options.normalize ? options.normalize(raw) : raw);
    return parsed.success ? { result: parsed.data } : { problem: formatIssues(parsed.error) };
  };

  const done = (result: Result): CliAgentRun<Result> => {
    const totalMs = Date.now() - started;
    return {
      result,
      turns,
      usage,
      model: reportedModel ?? model ?? cli.name,
      timing: { totalMs, toolMs, modelMs: Math.max(0, totalMs - toolMs), toolCalls },
      session,
    };
  };

  try {
    for (;;) {
      const resumed = session !== null;
      const { exec, output, steered } = await invoke();
      turns += output.turns;
      toolMs += output.toolMs;
      toolCalls += output.toolCalls;
      usage.inputTokens += output.usage.inputTokens;
      usage.outputTokens += output.usage.outputTokens;
      usage.cachedInputTokens += output.usage.cachedInputTokens;
      reportedModel = output.model ?? reportedModel;
      if (cli.resumeCommand) session = output.session ?? session;

      if (options.signal?.aborted) throw aborted();

      if (steered && inbox) {
        const messages = inbox.take();
        const notice = [
          `The requester sent ${messages.length === 1 ? "this message" : "these messages"} while you were working:`,
          quoteMessages(messages.map((message) => message.text)),
          `You were stopped in the middle of a step to receive ${messages.length === 1 ? "it" : "them"}: run \`git status\` and look for anything left half done. Take ${messages.length === 1 ? "it" : "them"} into account from here on. If ${messages.length === 1 ? "it changes" : "they change"} what you are doing, change course; if ${messages.length === 1 ? "it asks" : "one asks"} a question, answer it in your summary. Then carry on with the task and finish it as your brief says.`,
        ].join("\n\n");
        prompt =
          session !== null
            ? `${notice}\n\nYour brief, including how to finish, is still in ${briefFile}.`
            : `${notice}\n\nThis is a new conversation: what you did before the message is in the working tree, not in your memory. ${inlineBrief === brief ? `Your brief follows.\n\n---\n\n${brief}` : readBrief}`;
        for (const message of messages) message.delivered();
        continue;
      }

      if (exec.timedOut) {
        throw new AgentError(
          "max_turns",
          `The ${role} (${cli.name}) was stopped after ${Math.round(cli.timeoutMs / 60_000)} minutes without finishing.`,
        );
      }

      const read = await readResult();
      if ("result" in read) return done(read.result);

      // A run that says it failed did, whatever its exit code: asking it again
      // for a result would only fail the same way.
      if (exec.exitCode !== 0 || output.error) {
        if (resumed) {
          // The conversation may be gone, not the agent: once more, from the brief.
          session = null;
          prompt = inlineBrief;
          continue;
        }
        const why =
          output.error ?? (tail(exec.stderr, 1500) || tail(output.text, 1500) || "no output");
        const hint = CREDENTIALS.test(why)
          ? " The agent has no working credentials in the sandbox: give them to it with AF_AGENT_ENV (and AF_SANDBOX_FILES) in .env and restart, or sign in once with `pnpm agent:login` (AF_SANDBOX_VOLUMES)."
          : "";
        throw new AgentError(
          "no_result",
          `${cli.name} failed as ${role} (exit code ${exec.exitCode}): ${why}${hint}`,
        );
      }

      // It answered in its reply instead of the file: accept that.
      const spoken = extractJson(output.text);
      if (spoken !== undefined) {
        const parsed = finish.schema.safeParse(
          options.normalize ? options.normalize(spoken) : spoken,
        );
        if (parsed.success) return done(parsed.data);
      }

      if (nudges < MAX_NUDGES) {
        nudges += 1;
        const notice = `You stopped without handing in a valid result: ${read.problem}. The work is not accepted until that file exists and is valid. Write it now at ${resultFile}, as "How to finish" in your brief describes, and change nothing else unless the work itself is unfinished.`;
        prompt =
          session !== null
            ? `${notice}\n\nYour brief is still in ${briefFile}.`
            : `${notice}\n\nThis is a new conversation: what you did is in the working tree (\`git status\` shows it), not in your memory. ${inlineBrief === brief ? `Your brief follows.\n\n---\n\n${brief}` : readBrief}`;
        continue;
      }
      if (options.fallback) return done(options.fallback(output.text));
      throw new AgentError(
        "no_result",
        `The ${role} (${cli.name}) finished without a valid result: ${read.problem}.`,
      );
    }
  } catch (error) {
    if (options.signal?.aborted && !(error instanceof AgentError)) throw aborted();
    throw error;
  } finally {
    inbox?.close();
    await reporting;
    await sandbox.exec(`rm -rf ${shellQuote(dir)}`).catch(() => undefined);
  }
}
