import { renderTaskList, type AgentFactoryClient, type RenderContext } from "@af/client";
import { chatLoop, type ChatIo } from "./chat";
import { UsageError } from "./errors";
import { resolveTaskId } from "./ids";
import { replayHistory, watchTask, type Terminal } from "./watch";

export const PICK_LIMIT = 10;

/** Lists the most recent tasks and asks which one to resume; null when the user declines. */
export async function pickTask(
  client: AgentFactoryClient,
  io: ChatIo,
  ctx: RenderContext,
): Promise<string | null> {
  const { tasks } = await client.listTasks({ limit: PICK_LIMIT });
  if (tasks.length === 0) {
    io.write("No tasks yet. Start one with: af submit <text>");
    return null;
  }
  const lines = renderTaskList(tasks, ctx);
  lines.forEach((line, index) => io.write(`${String(index + 1).padStart(2)}) ${line}`));
  for (;;) {
    const answer = await io.readLine(`Resume which task? (1-${tasks.length}, empty to quit) `);
    if (answer === null || answer.trim() === "") return null;
    const task = tasks[Number(answer.trim()) - 1];
    if (task && /^\d+$/.test(answer.trim())) return task.id;
    io.write(ctx.style.red(`Enter a number from 1 to ${tasks.length}.`));
  }
}

export interface ResumeOptions {
  client: AgentFactoryClient;
  term: Terminal;
  io: ChatIo;
  signal: AbortSignal;
  idArg?: string | undefined;
}

/** `af resume [id]`: show recent history, then continue the conversation. */
export async function resumeTask(options: ResumeOptions): Promise<void> {
  const { client, term, io, signal } = options;
  let id: string;
  if (options.idArg) {
    id = await resolveTaskId(client, options.idArg);
  } else {
    if (!term.interactive) {
      throw new UsageError("`af resume` needs a task id when there is no terminal to ask on.");
    }
    const picked = await pickTask(client, io, term.ctx);
    if (!picked) return;
    id = picked;
  }
  if (!term.interactive) {
    // Nothing to type into: behave like `af watch`.
    await watchTask(client, id, term, { fromStart: false, signal });
    return;
  }
  const after = await replayHistory(client, id, term, false);
  await chatLoop({ client, taskId: id, ctx: term.ctx, io, signal, after });
}
