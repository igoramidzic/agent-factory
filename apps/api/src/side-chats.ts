import { runSideChat, type Env, type ModelRegistry, type SideQuestion, type Task } from "@af/core";
import type { PgStore } from "@af/db";
import { HttpError } from "./errors";

/** Independent of task leases, steering, execution capacity and cancellation. */
export function createSideChats(
  store: Pick<PgStore, "sideChats" | "getTla" | "getAccessibleRepo">,
  models: ModelRegistry,
  env: Pick<
    Env,
    "AF_AUTHOR_MODEL" | "AF_MODEL_EFFORT" | "AF_CONTEXT_BUDGET" | "AF_CONVERSATION_MAX"
  >,
) {
  const chats = store.sideChats;
  const mainModel = async (task: Task) =>
    task.options.model ??
    (task.tlaId ? (await store.getTla(task.tlaId))?.settings.authorModel : undefined) ??
    env.AF_AUTHOR_MODEL;
  let active = 0;
  return {
    async history(task: Task, chatId?: string) {
      const [history, model] = await Promise.all([chats.history(task.id, chatId), mainModel(task)]);
      return { ...history, mainModel: model };
    },
    async ask(task: Task, input: SideQuestion) {
      const turns = await chats.turns(task.id, input.chatId);
      const previous = turns[input.after];
      if (
        previous?.id === input.id &&
        previous.question === input.question &&
        (!input.model || input.model === previous.model) &&
        (!input.effort || input.effort === previous.effort)
      )
        return previous;
      if (turns.length !== input.after || turns.some((turn) => turn.id === input.id))
        throw new HttpError(409, "conflict", "The side chat changed. Refresh and try again.");
      if (active >= env.AF_CONVERSATION_MAX)
        throw new HttpError(429, "busy", "Side chats are busy. Try again shortly.");
      active++;
      try {
        const last = turns.at(-1);
        const effort = input.effort ?? last?.effort ?? task.options.effort ?? env.AF_MODEL_EFFORT;
        const [model, repo, activity] = await Promise.all([
          input.model ?? last?.model ?? mainModel(task),
          task.repoId ? store.getAccessibleRepo(task.requesterId, task.repoId) : null,
          chats.activity(task.id),
        ]);
        let reply;
        try {
          reply = await runSideChat(
            {
              model: models.languageModel(model),
              effort,
              contextBudget: env.AF_CONTEXT_BUDGET,
              signal: AbortSignal.timeout(120_000),
            },
            {
              prompt: task.prompt,
              status: task.status,
              activity,
              phase: task.phase,
              repository: repo ? repo.tlaKey + "/" + repo.name : null,
              sources: task.options.contextRepos?.map((source) => source.tla + "/" + source.repo),
            },
            turns,
            input.question,
          );
        } catch {
          throw new HttpError(
            502,
            "side_chat_failed",
            "Could not answer in the side chat. Try again.",
          );
        }
        return await chats.append(task.id, { ...input, model, effort }, reply);
      } finally {
        active--;
      }
    },
  };
}
