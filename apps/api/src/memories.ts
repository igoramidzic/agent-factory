import {
  instructMemory,
  memoryChangesSchema,
  memoryImportSchema,
  memoryLimits,
  memoryQuestionSchema,
  memorySettingsSchema,
  ROUTES,
  sensitive,
  type ChangeMemoriesResult,
  type MemoriesDto,
  type MemoryAnswer,
  type MemoryChanges,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import { HttpError } from "./errors";
import { parse, RateLimiter, userOf } from "./http";
import type { Service } from "./service";

const ASK_MS = 60_000;

/** Every memory goes along with every request, so none of them may be a secret. */
function refuseSecrets(texts: string[]) {
  if (texts.some((text) => sensitive.test(text)))
    throw new HttpError(
      400,
      "invalid_request",
      "This looks like a credential. Memories go along with every request, so keep secrets out.",
    );
}

function refuse(reason: Extract<ChangeMemoriesResult, { refused: string }>["refused"]): never {
  throw reason === "full"
    ? new HttpError(
        409,
        "conflict",
        `Memory is full. It holds ${memoryLimits.total} memories, so delete some first.`,
      )
    : new HttpError(404, "not_found", "This memory is no longer there. Refresh and try again.");
}

/** A person's own memories, on the settings page. Nobody else can read or change them. */
export function registerMemories(
  api: FastifyInstance,
  { store, memoryModel }: Pick<Service, "store" | "memoryModel">,
) {
  api.get(ROUTES.memories, (request) => store.memories.read(userOf(request)));

  api.post(ROUTES.memories, async (request): Promise<MemoriesDto> => {
    const user = userOf(request);
    const changes: MemoryChanges = parse(memoryChangesSchema, request.body);
    refuseSecrets(changes.remember.map(({ text }) => text));
    const result = await store.changeMemories(user, changes);
    if ("refused" in result) refuse(result.refused);
    return store.memories.read(user);
  });

  api.post(ROUTES.importMemories, async (request): Promise<MemoriesDto> => {
    const user = userOf(request);
    const { text: texts } = parse(memoryImportSchema, request.body);
    refuseSecrets(texts);
    // An import can be longer than one change may be.
    for (let start = 0; start < texts.length; start += memoryLimits.changes) {
      const remember = texts
        .slice(start, start + memoryLimits.changes)
        .map((text) => ({ text, replaces: [] }));
      const result = await store.changeMemories(user, { remember, forget: [] });
      if ("refused" in result) refuse(result.refused);
    }
    return store.memories.read(user);
  });

  api.put(ROUTES.memorySettings, async (request) => {
    const user = userOf(request);
    await store.memories.setEnabled(user, parse(memorySettingsSchema, request.body).enabled);
    return store.memories.read(user);
  });

  api.delete(ROUTES.memories, async (request) => {
    const user = userOf(request);
    await store.memories.clear(user);
    return store.memories.read(user);
  });

  if (!memoryModel) return;
  /** Every question is a model request. */
  const questions = new RateLimiter(20, 60_000, "Too many requests. Try again in a minute.");
  api.post(ROUTES.askMemory, async (request): Promise<MemoryAnswer> => {
    const user = userOf(request);
    const question = parse(memoryQuestionSchema, request.body);
    questions.take(user);
    const { memories: list } = await store.memories.read(user);
    let answer;
    try {
      answer = await instructMemory(
        memoryModel(),
        question,
        { list, change: (changes) => store.changeMemories(user, changes) },
        AbortSignal.timeout(ASK_MS),
      );
    } catch {
      // Provider errors may contain the prompt.
      throw new HttpError(502, "memory_failed", "Could not update memory. Try again.");
    }
    const { reply, update } = answer;
    return { ...(await store.memories.read(user)), reply, ...(update && { update }) };
  });
}
