import {
  generateTaskTitle,
  runSideChat,
  sideChatQuerySchema,
  sideQuestionSchema,
  traced,
  type Env,
  type LanguageModel,
  type ModelRegistry,
  type SideQuestion,
  type Task,
} from "@af/core";
import type { PgStore } from "@af/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { HttpError } from "./errors";
import { parse } from "./http";
import { requireModel } from "./launch";
import type { Service } from "./service";

export type SideChats = ReturnType<typeof createSideChats>;

/** Independent of task leases, steering, execution capacity and cancellation. */
export function createSideChats(
  store: Pick<PgStore, "sideChats" | "getTla" | "getAccessibleRepo">,
  models: ModelRegistry,
  env: Pick<
    Env,
    "AF_AUTHOR_MODEL" | "AF_MODEL_EFFORT" | "AF_CONTEXT_BUDGET" | "AF_CONVERSATION_MAX"
  >,
  /** Names a new side chat from its first question, like a new chat. */
  titleModel?: (tlaId: string | null, chatModel?: string) => Promise<LanguageModel>,
) {
  const chats = store.sideChats;
  const mainModel = async (task: Task) =>
    task.options.model ??
    (task.tlaId ? (await store.getTla(task.tlaId))?.settings.authorModel : undefined) ??
    env.AF_AUTHOR_MODEL;
  async function answer(
    task: Task,
    input: SideQuestion,
    turns: Awaited<ReturnType<typeof chats.turns>>,
  ) {
    const last = turns.at(-1);
    const effort = input.effort ?? last?.effort ?? task.options.effort ?? env.AF_MODEL_EFFORT;
    const [model, repo, activity] = await Promise.all([
      input.model ?? last?.model ?? mainModel(task),
      task.repoId ? store.getAccessibleRepo(task.requesterId, task.repoId) : null,
      chats.activity(task.id),
    ]);
    // Named alongside the first answer, so the name is ready when the answer is.
    const naming =
      input.after === 0 && titleModel
        ? titleModel(task.tlaId, model)
            .then((titleModel) =>
              generateTaskTitle(titleModel, input.question, null, AbortSignal.timeout(15_000)),
            )
            .catch(() => "")
        : undefined;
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
          repository: repo ? repo.tlaKey + "/" + repo.name : null,
          sources: task.options.contextRepos?.map((source) => source.tla + "/" + source.repo),
        },
        turns,
        input.question,
      );
    } catch {
      throw new HttpError(502, "side_chat_failed", "Could not answer in the side chat. Try again.");
    }
    const turn = await chats.append(task.id, { ...input, model, effort }, reply);
    const title = await naming;
    if (title) await chats.name(task.id, input.chatId, title).catch(() => undefined);
    return turn;
  }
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
        return await traced(
          {
            name: "Side chat",
            type: "task",
            // A question that is sent again after a failure is the same one.
            trace: `side-chat:${task.id}:${input.id}`,
            input: () => input.question,
            facts: { chat: task.id, side_chat: input.chatId, user: task.requesterId },
          },
          async (span) => {
            const turn = await answer(task, input, turns);
            const { model, effort, kind, text } = turn;
            span.add({ output: () => text, facts: { model, effort, kind } });
            return turn;
          },
        );
      } finally {
        active--;
      }
    },
  };
}

export function registerSideChats(
  api: FastifyInstance,
  sideChats: SideChats,
  { ownTask, taskModels }: Pick<Service, "ownTask" | "taskModels">,
) {
  async function besides(request: FastifyRequest) {
    const task = await ownTask(request);
    if (task.options.reviewOnly) throw new HttpError(404, "not_found", "No such task.");
    return task;
  }
  api.get("/tasks/:id/side-chats", async (request) => {
    const task = await besides(request);
    const { chatId } = parse(sideChatQuerySchema, request.query);
    return { ...(await sideChats.history(task, chatId)), models: taskModels };
  });
  api.post("/tasks/:id/side-chats", async (request) => {
    const task = await besides(request);
    const input = parse(sideQuestionSchema, request.body);
    requireModel({ taskModels }, input.model);
    return sideChats.ask(task, input);
  });
}
