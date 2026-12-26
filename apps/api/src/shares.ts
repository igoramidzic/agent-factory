/** Read-only links to a chat, up to the message its owner chose. */

import {
  shareChatSchema,
  shareTokenSchema,
  type ChatShare,
  type SharedChat,
  type Task,
} from "@af/core";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { HttpError } from "./errors";
import { parse, userOf } from "./http";
import type { Service } from "./service";

export function registerShares(
  api: FastifyInstance,
  { store: { shares }, ownTask }: Pick<Service, "store" | "ownTask">,
) {
  async function shareable(request: FastifyRequest): Promise<Task> {
    const task = await ownTask(request);
    const { workflow, reviewOnly, setupEnvironment } = task.options;
    if (workflow !== "conversation" || reviewOnly || setupEnvironment || task.agent)
      throw new HttpError(409, "conflict", "This chat cannot be shared.");
    return task;
  }

  const path = "/tasks/:id/share";
  api.get(path, async (request): Promise<ChatShare> => shares.state((await shareable(request)).id));
  api.put(path, async (request): Promise<ChatShare> => {
    const { id } = await shareable(request);
    await shares.share(id, parse(shareChatSchema, request.body).through);
    return shares.state(id);
  });
  api.delete(path, async (request): Promise<ChatShare> => {
    const { id } = await shareable(request);
    await shares.stop(id);
    return shares.state(id);
  });

  // The only way to read any part of another person's chat. Everyone here is signed in.
  api.get("/shared-chats/:token", async (request): Promise<SharedChat> => {
    const token = shareTokenSchema.safeParse((request.params as { token?: unknown }).token);
    const chat = token.success ? await shares.read(token.data, userOf(request)) : null;
    if (!chat) throw new HttpError(404, "not_found", "This chat is not shared.");
    return chat;
  });
}
