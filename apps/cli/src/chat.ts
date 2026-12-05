/**
 * The interactive conversation loop behind `af submit` and `af resume`. All I/O is
 * injected (`readLine`, `write`, the abort signal) so it runs the same in a TTY and in tests.
 */
import {
  ApiError,
  followTask,
  renderEvent,
  renderOutcome,
  renderQuestion,
  renderTaskDetail,
  shortId,
  type AgentFactoryClient,
  type RenderContext,
} from "@af/client";
import type { InputRequestDto, TaskDetailDto } from "@af/core";
import { replyHint } from "./hints";
import { parseReplyLine } from "./reply";

export interface ChatIo {
  /** Resolves null on EOF (Ctrl-D) or Ctrl-C at the prompt. */
  readLine(prompt: string): Promise<string | null>;
  write(text: string): void;
}

export interface ChatOptions {
  client: AgentFactoryClient;
  taskId: string;
  ctx: RenderContext;
  io: ChatIo;
  /** Fires on Ctrl-C while the task runs: detach, do not cancel. */
  signal: AbortSignal;
  /** Last event seq already shown; following starts after it. */
  after?: number;
  /** Delay before re-checking a task whose answered question is still showing. */
  settleMs?: number;
}

export const PROMPT = "> ";

const HELP = [
  "Type a message to continue the conversation, or one of:",
  "  /status   show the task",
  "  /cancel   cancel the task (only while it waits for your answer)",
  "  /help     this help",
  "  /exit     leave (also /quit or Ctrl-D); the task keeps its state on the server",
];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function answerHint(input: InputRequestDto): string {
  return input.kind === "escalation"
    ? 'Answer with an option number, text, or flags: --fix R1-F1 --accept R2-F1 --note "...", --fix-all, --accept-all, --abandon'
    : input.options.length > 0
      ? "Answer with an option number, an option id, or free text."
      : "Type your answer.";
}

export function resumeLine(taskId: string): string {
  return `Come back later with: af resume ${shortId(taskId)}`;
}

/** Runs until the user leaves or detaches. Never cancels the task on its own. */
export async function chatLoop(options: ChatOptions): Promise<void> {
  const { client, taskId, ctx, io, signal } = options;
  const { style } = ctx;
  const say = (line = "") => io.write(line);
  let after = options.after ?? 0;
  let lastAnswered: string | null = null;

  for (;;) {
    let task: TaskDetailDto;
    try {
      task = await followTask(client, taskId, {
        after,
        signal,
        onEvent: (event) => {
          after = Math.max(after, event.seq);
          for (const line of renderEvent(event, ctx)) say(line);
        },
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        say();
        say(`Detached. The task keeps running on the server. ${resumeLine(taskId)}`);
        return;
      }
      throw error;
    }

    const pending = task.pendingInput;
    if (task.status === "awaiting_input") {
      if (!pending) throw new Error("The task is waiting for input but sent no question.");
      if (pending.id === lastAnswered) {
        // Accepted, but the worker has not picked the task up yet.
        await sleep(options.settleMs ?? 1000);
        continue;
      }
      say();
      for (const line of renderQuestion(pending, ctx, answerHint(pending))) say(line);
    } else {
      say();
      for (const line of renderOutcome(task, ctx)) say(line);
      say(style.dim("Type a follow-up message to continue, or /help."));
    }

    const outcome = await promptUntilAction(task);
    if (outcome === "leave") {
      say(resumeLine(taskId));
      return;
    }
    if (outcome.answered) lastAnswered = outcome.answered;
  }

  /** Reads lines until one sends something to the server; "leave" ends the chat. */
  async function promptUntilAction(
    task: TaskDetailDto,
  ): Promise<"leave" | { answered: string | null }> {
    const pending = task.status === "awaiting_input" ? task.pendingInput : null;
    for (;;) {
      const raw = await io.readLine(PROMPT);
      if (raw === null) {
        say();
        return "leave";
      }
      const line = raw.trim();
      if (line === "") continue;

      if (/^\/[A-Za-z]+$/.test(line)) {
        const command = line.toLowerCase();
        if (command === "/exit" || command === "/quit") return "leave";
        if (command === "/help") {
          for (const l of HELP) say(l);
        } else if (command === "/status") {
          const fresh = await client.getTask(taskId);
          for (const l of renderTaskDetail(fresh, ctx, { replyHint })) say(l);
        } else if (command === "/cancel") {
          if (!pending) {
            say(style.red("Nothing to cancel: the task is not waiting."));
            continue;
          }
          try {
            const cancelled = await client.cancel(taskId);
            say(style.dim(`Task is now ${cancelled.status}.`));
            return { answered: null };
          } catch (error) {
            if (!(error instanceof ApiError)) throw error;
            say(style.red(error.message));
          }
        } else {
          say(style.red(`Unknown command ${line}. Type /help.`));
        }
        continue;
      }

      try {
        if (pending) {
          const parsed = parseReplyLine(pending, line);
          if (!parsed.ok) {
            say(style.red(parsed.error));
            continue;
          }
          await client.reply(taskId, parsed.request);
          say(style.dim("Answer sent."));
          return { answered: pending.id };
        }
        await client.sendMessage(taskId, { text: line });
        return { answered: null };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        say(style.red(error.message));
      }
    }
  }
}
