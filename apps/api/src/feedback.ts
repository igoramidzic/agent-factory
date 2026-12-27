/** What people think of the agent's responses and of their chats. */

import {
  saveFeedbackSchema,
  searchFeedbackSchema,
  sensitive,
  type ChatFeedback,
  type FoundFeedback,
  type Task,
} from "@af/core";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { HttpError } from "./errors";
import { parse, userOf } from "./http";
import type { Service } from "./service";

export function registerFeedback(
  api: FastifyInstance,
  { store: { feedback }, ownTask }: Pick<Service, "store" | "ownTask">,
) {
  async function chat(request: FastifyRequest): Promise<Task> {
    const task = await ownTask(request);
    if (task.options.workflow !== "conversation")
      throw new HttpError(409, "conflict", "This task is read-only.");
    return task;
  }

  api.get("/feedback", async (request): Promise<FoundFeedback> => {
    const query = parse(searchFeedbackSchema, request.query);
    return feedback.search(userOf(request), query);
  });

  const path = "/tasks/:id/feedback";
  api.get(path, async (request): Promise<ChatFeedback> => feedback.read((await chat(request)).id));
  api.put(path, async (request): Promise<ChatFeedback> => {
    const { id } = await chat(request);
    const input = parse(saveFeedbackSchema, request.body);
    // Unlike the chat, others get to read this.
    if (sensitive.test(input.details))
      throw new HttpError(
        400,
        "invalid_request",
        "This looks like a credential. Others can read feedback, so keep secrets out.",
      );
    await feedback.save(id, input);
    return feedback.read(id);
  });
}
