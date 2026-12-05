import {
  followTask,
  isTerminalStatus,
  listAllEvents,
  renderEvent,
  renderOutcome,
  renderQuestion,
  type AgentFactoryClient,
  type RenderContext,
} from "@af/client";
import type { InputRequestDto, ReplyRequest } from "@af/core";
import { parseReply, lineToReplyArgs } from "./reply";
import { replyHint } from "./hints";

/** The terminal, abstracted so the watch loop is the same for TTY, pipes, and tests. */
export interface Terminal {
  ctx: RenderContext;
  /** Both stdin and stdout are a TTY, so asking questions is possible. */
  interactive: boolean;
  out(line: string): void;
  /** Resolves null when the user gives up (Ctrl-C / EOF). */
  ask(prompt: string): Promise<string | null>;
}

const HISTORY_TAIL = 20;

export interface WatchOptions {
  fromStart: boolean;
  signal: AbortSignal;
}

export async function watchTask(
  client: AgentFactoryClient,
  taskId: string,
  term: Terminal,
  options: WatchOptions,
): Promise<void> {
  const { ctx } = term;
  const history = await listAllEvents(client, taskId, 0);
  const shown = options.fromStart ? history : history.slice(-HISTORY_TAIL);
  if (shown.length < history.length) {
    term.out(
      ctx.style.dim(
        `... ${history.length - shown.length} earlier events hidden (--from-start shows all)`,
      ),
    );
  }
  for (const event of shown) for (const line of renderEvent(event, ctx)) term.out(line);

  let after = history[history.length - 1]?.seq ?? 0;
  let lastAnswered: string | null = null;

  for (;;) {
    let task;
    try {
      task = await followTask(client, taskId, {
        after,
        signal: options.signal,
        onEvent: (event) => {
          after = Math.max(after, event.seq);
          for (const line of renderEvent(event, ctx)) term.out(line);
        },
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        term.out("");
        term.out(
          `Detached. The task keeps running on the server; rejoin with: af watch ${taskId.slice(0, 8)}`,
        );
        return;
      }
      throw error;
    }

    if (isTerminalStatus(task.status)) {
      term.out("");
      for (const line of renderOutcome(task, ctx)) term.out(line);
      return;
    }

    const pending = task.pendingInput;
    if (!pending) throw new Error("The task is waiting for input but the server sent no question.");
    if (pending.id === lastAnswered) {
      // The reply was accepted but the worker has not picked the task up yet.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      continue;
    }

    term.out("");
    for (const line of renderQuestion(pending, ctx, replyHint(pending, taskId))) term.out(line);
    if (!term.interactive) return;

    const request = await promptForReply(term, pending);
    if (!request) {
      term.out("Detached. Answer later with `af reply`.");
      return;
    }
    await client.reply(taskId, request);
    lastAnswered = pending.id;
    term.out(ctx.style.dim("Answer sent."));
  }
}

/** Asks until the line parses into a valid reply; null means the user bailed out. */
export async function promptForReply(
  term: Terminal,
  pending: InputRequestDto,
): Promise<ReplyRequest | null> {
  const hint =
    pending.kind === "escalation"
      ? "Answer (number, text, or `fix R1-F1 accept R1-F2`): "
      : "Answer (number or text): ";
  for (;;) {
    const line = await term.ask(hint);
    if (line === null) return null;
    if (line.trim() === "") continue;
    const parsed = parseReply(pending, lineToReplyArgs(line));
    if (parsed.ok) return parsed.request;
    term.out(term.ctx.style.red(parsed.error));
  }
}
