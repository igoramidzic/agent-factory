/**
 * The interactive chat behind `af`, `af submit` and `af resume`. One prompt stays
 * open while the current task's events stream above it, and a typed line goes to
 * that task, whatever it is doing:
 *
 *  - no task open: the line starts one;
 *  - the task is working: the line steers it (the author reads it at its next step);
 *  - the task asks a question: the line answers it;
 *  - the task has stopped: the line is a follow-up, its next turn.
 *
 * Slash commands switch tasks and do the rest. All I/O is injected, so it runs the
 * same in a terminal and in tests.
 */
import {
  ApiError,
  followTask,
  listAllEvents,
  renderCatalog,
  renderEvent,
  renderOutcome,
  renderQuestion,
  renderTaskDetail,
  renderTaskList,
  shortId,
  type AgentFactoryClient,
  type RenderContext,
} from "@af/client";
import type { ConnectionDto, CreateTaskRequest, InputRequestDto, TaskDto } from "@af/core";
import { repoCount } from "./account";
import { replyHint } from "./hints";
import { resolveTaskId } from "./ids";
import { parseReplyLine } from "./reply";

export interface SessionIo {
  /** Prints a line above the prompt. */
  write(text: string): void;
  /** Shows the prompt, ready for the next line. */
  prompt(text: string): void;
  /** The lines the user enters; ends when they leave. */
  lines: AsyncIterable<string>;
  close(): void;
}

export interface SessionOptions {
  client: AgentFactoryClient;
  ctx: RenderContext;
  io: SessionIo;
  /** Delay before re-checking a task whose answered question is still showing. */
  settleMs?: number;
  /**
   * Sends the person to choose repositories, printing through `out`, and resolves with
   * the connection once the choice changes, the wait times out, or `signal` fires.
   * Without it, /connect points to `af connect`.
   */
  connectRepos?: (out: (line: string) => void, signal: AbortSignal) => Promise<ConnectionDto>;
}

export type StartWith =
  | { kind: "none" }
  /** Create this task, then follow it. */
  | { kind: "submit"; request: CreateTaskRequest }
  /** Open this task: recent history, then live events. */
  | { kind: "open"; taskId: string }
  /** List recent tasks to open one. */
  | { kind: "pick" };

const HISTORY_TAIL = 20;
const RECENT_TASKS = 10;
/** The chat's prompt. The same whatever the task is doing; its events say that. */
export const PROMPT = "af › ";

export interface SlashCommand {
  name: string;
  /** Other names that run it. */
  aliases?: string[];
  /** Its arguments, as shown in help: `<required>` or `[optional]`. */
  args?: string;
  description: string;
}

/** The chat's slash commands, for /help and the menu that opens on "/". */
export const COMMANDS: SlashCommand[] = [
  {
    name: "/new",
    args: "[text]",
    description: "leave the current task (it keeps running) and start another",
  },
  { name: "/tasks", aliases: ["/list"], description: "your recent tasks, numbered" },
  { name: "/open", args: "<n|id>", description: "switch to a task from /tasks, or by id" },
  { name: "/status", description: "show the current task" },
  { name: "/cancel", description: "cancel the current task" },
  { name: "/repos", description: "the repositories you can submit to" },
  { name: "/connect", description: "choose which repositories Agent Factory may work on" },
  { name: "/help", description: "this help" },
  {
    name: "/exit",
    aliases: ["/quit"],
    description: "leave (also /quit, Ctrl-D, or Ctrl-C twice); tasks keep running",
  },
];

export const HELP = [
  "Type to talk to the current task:",
  "  with no task open, your message starts one",
  "  while it works, your message steers it",
  "  when it asks a question, your message answers it",
  "  once it has stopped, your message is a follow-up on the same branch and PR",
  "",
  "Commands (type / to pick one):",
  ...COMMANDS.map((c) => `  ${`${c.name} ${c.args ?? ""}`.padEnd(16)}${c.description}`),
];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function answerHint(input: InputRequestDto): string {
  return input.kind === "escalation"
    ? 'Answer with an option number, text, or flags: --fix R1-F1 --accept R2-F1 --note "...", --fix-all, --accept-all, --abandon'
    : input.options.length > 0
      ? "Answer with an option number, an option id, or free text."
      : "Type your answer.";
}

export class ChatSession {
  private taskId: string | null = null;
  /** Seq of the last event shown for the current task. */
  private after = 0;
  private follower: AbortController | null = null;
  /** Set when the task was restarted while its follower was finishing. */
  private followAgain = false;
  private lastAnswered: string | null = null;
  private recent: TaskDto[] = [];
  /** Waiting, in the background, for a repository choice made from /connect. */
  private connecting: AbortController | null = null;

  constructor(private readonly options: SessionOptions) {}

  get currentTask(): string | null {
    return this.taskId;
  }

  private say(line = ""): void {
    this.options.io.write(line);
  }

  private get style() {
    return this.options.ctx.style;
  }

  async start(start: StartWith): Promise<void> {
    switch (start.kind) {
      case "submit":
        return this.submit(start.request);
      case "open":
        return this.open(start.taskId, false);
      case "pick":
        return this.listTasks();
      case "none":
        this.say(this.style.dim("Describe a task to start one, or type /help."));
    }
  }

  /** One line from the user. Resolves "exit" when they asked to leave. */
  async handle(raw: string): Promise<"exit" | undefined> {
    const line = raw.trim();
    if (line === "") return undefined;
    try {
      if (/^\/[A-Za-z]+(\s|$)/.test(line)) return await this.command(line);
      await this.message(line);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const hint = error instanceof ApiError && error.status === 401 ? " (run `af login`)" : "";
      this.say(this.style.red(`${message}${hint}`));
    }
    return undefined;
  }

  /** Stop following. The task itself carries on on the server. */
  close(): void {
    this.detach();
    this.connecting?.abort();
    if (this.taskId) {
      this.say(
        this.style.dim(
          `Task ${shortId(this.taskId)} carries on on the server. Come back with: af resume ${shortId(this.taskId)}`,
        ),
      );
    }
  }

  // -------------------------------------------------------------------------

  private async message(text: string): Promise<void> {
    const { client } = this.options;
    if (!this.taskId) return this.submit({ prompt: text });

    const taskId = this.taskId;
    const task = await client.getTask(taskId);
    const pending = task.status === "awaiting_input" ? task.pendingInput : null;
    if (pending) {
      const parsed = parseReplyLine(pending, text);
      if (!parsed.ok) {
        this.say(this.style.red(parsed.error));
        return;
      }
      await client.reply(taskId, parsed.request);
      this.lastAnswered = pending.id;
      this.say(this.style.dim("Answer sent."));
      this.follow(true);
      return;
    }

    const working = task.status === "queued" || task.status === "running";
    await client.sendMessage(taskId, { text });
    this.say(
      this.style.dim(
        working
          ? "Sent. The author reads it at its next step."
          : "Sent. The task starts its next turn.",
      ),
    );
    this.follow(!working);
  }

  private async command(line: string): Promise<"exit" | undefined> {
    const [name = "", ...rest] = line.split(/\s+/);
    const arg = line.slice(name.length).trim();
    switch (name.toLowerCase()) {
      case "/exit":
      case "/quit":
        return "exit";
      case "/help":
        for (const l of HELP) this.say(l);
        return undefined;
      case "/new":
        this.detach();
        this.taskId = null;
        if (arg) await this.submit({ prompt: arg });
        else this.say(this.style.dim("Describe the task to start it."));
        return undefined;
      case "/tasks":
      case "/list":
        await this.listTasks();
        return undefined;
      case "/open":
        if (rest.length !== 1) {
          this.say(this.style.red("Usage: /open <number from /tasks, or task id>"));
          return undefined;
        }
        await this.open(await this.pickTarget(rest[0]!), false);
        return undefined;
      case "/status": {
        const taskId = this.requireTask();
        if (!taskId) return undefined;
        const task = await this.options.client.getTask(taskId);
        for (const l of renderTaskDetail(task, this.options.ctx, { replyHint })) this.say(l);
        return undefined;
      }
      case "/cancel": {
        const taskId = this.requireTask();
        if (!taskId) return undefined;
        const task = await this.options.client.cancel(taskId);
        this.say(this.style.dim(`Task ${shortId(taskId)} is now ${task.status}.`));
        this.follow(true);
        return undefined;
      }
      case "/repos":
        for (const l of renderCatalog(await this.options.client.catalog(), this.options.ctx)) {
          this.say(l);
        }
        return undefined;
      case "/connect":
        this.connect();
        return undefined;
      default:
        this.say(this.style.red(`Unknown command ${name}. Type /help.`));
        return undefined;
    }
  }

  /**
   * Opens the repository choice and waits for it in the background, so the chat stays
   * usable meanwhile; the new count is announced when it arrives.
   */
  private connect(): void {
    const { connectRepos } = this.options;
    if (!connectRepos) {
      this.say(this.style.dim("Run `af connect` to choose repositories."));
      return;
    }
    this.connecting?.abort();
    const controller = new AbortController();
    this.connecting = controller;
    connectRepos((line) => this.say(line), controller.signal)
      .then((connection) => {
        if (controller.signal.aborted) return;
        this.say(
          `${repoCount(connection.repos)} connected as ${connection.login}. /repos lists them.`,
        );
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        this.say(this.style.red(error instanceof Error ? error.message : String(error)));
      })
      .finally(() => {
        if (this.connecting === controller) this.connecting = null;
      });
  }

  private requireTask(): string | null {
    if (!this.taskId) this.say(this.style.red("No task is open. Start one, or /open one."));
    return this.taskId;
  }

  private async submit(request: CreateTaskRequest): Promise<void> {
    const task = await this.options.client.createTask(request);
    this.say(this.style.dim(`Task ${task.id}`));
    await this.open(task.id, true);
  }

  private async listTasks(): Promise<void> {
    const { tasks } = await this.options.client.listTasks({ limit: RECENT_TASKS });
    this.recent = tasks;
    if (tasks.length === 0) {
      this.say(this.style.dim("No tasks yet. Describe one to start it."));
      return;
    }
    renderTaskList(tasks, this.options.ctx).forEach((line, index) =>
      this.say(`${String(index + 1).padStart(2)}) ${line}`),
    );
    this.say(this.style.dim("Open one with /open <number>."));
  }

  private async pickTarget(target: string): Promise<string> {
    if (/^\d{1,2}$/.test(target)) {
      const task = this.recent[Number(target) - 1];
      if (!task) throw new Error(`There is no task ${target} in the last /tasks list.`);
      return task.id;
    }
    return resolveTaskId(this.options.client, target);
  }

  /** Switch to a task: its history (the recent part unless `whole`), then live events. */
  private async open(taskId: string, whole: boolean): Promise<void> {
    this.detach();
    this.taskId = taskId;
    this.lastAnswered = null;
    const events = await listAllEvents(this.options.client, taskId, 0);
    const shown = whole ? events : events.slice(-HISTORY_TAIL);
    if (shown.length < events.length) {
      this.say(this.style.dim(`... ${events.length - shown.length} earlier events hidden`));
    }
    for (const event of shown) for (const l of renderEvent(event, this.options.ctx)) this.say(l);
    this.after = events.at(-1)?.seq ?? 0;
    this.follow();
  }

  private detach(): void {
    this.follower?.abort();
    this.follower = null;
    this.followAgain = false;
  }

  /**
   * Follow the current task's events until it stops or asks. While already
   * following, nothing changes, unless the task was just `restarted` (it had
   * stopped, and an answer, follow-up or cancel moved it on): the follower may be
   * about to report the old stop, so it looks again after that.
   */
  private follow(restarted = false): void {
    const taskId = this.taskId;
    if (!taskId) return;
    if (this.follower) {
      if (restarted) this.followAgain = true;
      return;
    }
    const controller = new AbortController();
    this.follower = controller;
    void this.followUntilStopped(taskId, controller.signal)
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        this.say(this.style.red(`Lost the task's event stream: ${message}. /open it to retry.`));
      })
      .finally(() => {
        if (this.follower !== controller) return;
        this.follower = null;
        if (this.followAgain) {
          this.followAgain = false;
          this.follow();
        }
      });
  }

  private async followUntilStopped(taskId: string, signal: AbortSignal): Promise<void> {
    const { client, ctx } = this.options;
    for (;;) {
      const task = await followTask(client, taskId, {
        after: this.after,
        signal,
        onEvent: (event) => {
          if (signal.aborted) return;
          this.after = Math.max(this.after, event.seq);
          for (const l of renderEvent(event, ctx)) this.say(l);
        },
      });
      if (signal.aborted) return;
      if (task.status === "awaiting_input") {
        const pending = task.pendingInput;
        if (!pending) throw new Error("The task is waiting for input but sent no question.");
        if (pending.id === this.lastAnswered) {
          // Answered, but the worker has not picked the task up yet.
          await sleep(this.options.settleMs ?? 1000);
          continue;
        }
        this.say();
        for (const l of renderQuestion(pending, ctx, answerHint(pending))) this.say(l);
        return;
      }
      if (this.followAgain) return;
      this.say();
      for (const l of renderOutcome(task, ctx)) this.say(l);
      this.say(this.style.dim("Type a follow-up to continue, or /new for another task."));
      return;
    }
  }
}

/** Runs the chat until the user leaves. Never cancels a task on its own. */
export async function runSession(options: SessionOptions, start: StartWith): Promise<void> {
  const session = new ChatSession(options);
  const { io } = options;
  try {
    await session.start(start);
    io.prompt(PROMPT);
    for await (const line of io.lines) {
      if ((await session.handle(line)) === "exit") break;
      io.prompt(PROMPT);
    }
  } finally {
    session.close();
    io.close();
  }
}
