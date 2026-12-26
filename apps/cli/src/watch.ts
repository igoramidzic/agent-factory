import {
  eventRenderer,
  followTask,
  listAllEvents,
  renderOutcome,
  shortId,
  type AgentFactoryClient,
  type RenderContext,
} from "@af/client";
import { followUpHint } from "./hints";

/** The terminal, abstracted so watching is the same for TTY, pipes, and tests. */
export interface Terminal {
  ctx: RenderContext;
  /** Both stdin and stdout are a TTY, so a chat can be held in it. */
  interactive: boolean;
  out(line: string): void;
}

const HISTORY_TAIL = 20;

export interface WatchOptions {
  fromStart: boolean;
  signal: AbortSignal;
  /** Skip the history replay and follow events after this seq (used after `af send`). */
  after?: number;
}

/** Prints a task's history, or only its recent tail. Returns what goes on from its last event. */
export async function replayHistory(
  client: AgentFactoryClient,
  taskId: string,
  { ctx, out }: Pick<Terminal, "ctx" | "out">,
  whole: boolean,
) {
  const history = await listAllEvents(client, taskId);
  const hidden = whole ? 0 : Math.max(0, history.length - HISTORY_TAIL);
  if (hidden) {
    const all = `af watch ${shortId(taskId)} --from-start`;
    out(ctx.style.dim(`... ${hidden} earlier events hidden. See them with: ${all}`));
  }
  const render = eventRenderer(ctx);
  for (const line of history.map(render).slice(hidden).flat()) out(line);
  return { after: history.at(-1)?.seq ?? 0, render };
}

/** Prints a task's events until it has stopped, or until the user leaves. */
export async function watchTask(
  client: AgentFactoryClient,
  taskId: string,
  term: Terminal,
  options: WatchOptions,
): Promise<void> {
  const { ctx } = term;
  const { after, render } =
    options.after === undefined
      ? await replayHistory(client, taskId, term, options.fromStart)
      : { after: options.after, render: eventRenderer(ctx) };
  try {
    const task = await followTask(client, taskId, {
      after,
      signal: options.signal,
      onEvent: (event) => {
        for (const line of render(event)) term.out(line);
      },
    });
    term.out("");
    for (const line of renderOutcome(task, ctx)) term.out(line);
    term.out(ctx.style.dim(followUpHint(task)));
  } catch (error) {
    if (!(error instanceof Error && error.name === "AbortError")) throw error;
    term.out("");
    term.out(
      `Detached. The task keeps running on the server; rejoin with: af watch ${shortId(taskId)}`,
    );
  }
}
