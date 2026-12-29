/** Messages to a chat that exists. */

import {
  queuedMessageActionSchema,
  sendMessageRequestSchema,
  type MessageTurn,
  type Task,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import { requireCurrentBranch, type Drafts } from "./drafts";
import { HttpError } from "./errors";
import { parse, principalOf } from "./http";
import { checkTurn, requireModel } from "./launch";
import type { Service } from "./service";
import type { TaskViews } from "./task-views";

/** Older clients can still include normalized chat files inline. */
export const chatBody = { bodyLimit: 5 * 1024 * 1024 };

// Tasks from before chats ran elsewhere, and nothing can resume them.
function requireConversation(task: Task) {
  if (task.options.workflow !== "conversation")
    throw new HttpError(
      409,
      "conflict",
      "This task is available for history only. Start a new chat to continue.",
    );
}

/** A sub-agent is written to by the chat that started it, never by the person directly. */
function requireOwnChat(task: Task) {
  if (task.agent)
    throw new HttpError(
      409,
      "conflict",
      "A sub-agent takes messages only from the chat that started it. Write to that chat instead.",
    );
}

export function registerMessages(
  api: FastifyInstance,
  service: Service,
  views: TaskViews,
  drafts: Drafts,
) {
  const { store, chat, ownTask } = service;

  /** The store checks again under a lock, against the task as it is then. */
  async function requirePossible(task: Task, turn: MessageTurn) {
    requireModel(service, turn.model);
    // A draft is published from its own repository, wherever the chat works now.
    const { publicationRevision } = turn;
    const repoId =
      (publicationRevision && (await store.draftRepository(task.id, publicationRevision))) ||
      task.repoId;
    const repo = repoId
      ? (await store.listReposForUser(task.requesterId)).find((r) => r.id === repoId)
      : null;
    if (repo === undefined)
      throw new HttpError(403, "forbidden", "Repository access is unavailable.");
    checkTurn(service, turn, turn.model ?? task.options.model, repo);
    if (!publicationRevision) return;
    if (repo?.readOnly)
      throw new HttpError(
        409,
        "conflict",
        "You don’t have push access to this repository, so its changes can’t be published.",
      );
    if (!repo || !chat?.publishes.includes(repo.scmProvider) || task.options.setupEnvironment)
      throw new HttpError(409, "conflict", "Publication unavailable.");
    const repository = repoId === task.repoId ? {} : { tla: repo.tlaKey, repo: repo.name };
    requireCurrentBranch(await drafts.read(task, { repository }));
  }

  // Once the chat has stopped, a message starts its next turn, with everything it already
  // knows. While it works, the message steers the turn in progress unless it is to wait for
  // the next one.
  api.post("/tasks/:id/messages", chatBody, async (request) => {
    const task = await ownTask(request);
    requireConversation(task);
    requireOwnChat(task);
    const { text, requestId, turn, scopeVersion, queue, sideChatId } = parse(
      sendMessageRequestSchema,
      request.body,
    );
    if (sideChatId && !service.sideChats)
      throw new HttpError(409, "conflict", "Side chats are disabled.");
    if (
      task.options.setupEnvironment &&
      turn &&
      (turn.intent !== "ask" || turn.attachment || turn.planning)
    )
      throw new HttpError(409, "conflict", "Project setup accepts read-only questions.");
    if (task.status === "running" && task.cancelRequested)
      throw new HttpError(409, "conflict", "This task is being cancelled.");
    if (turn) {
      if (!requestId)
        throw new HttpError(400, "invalid_request", "Choose a chat and include a request ID.");
      await requirePossible(task, turn);
    }
    const posted = await store.postMessage(task.id, text, {
      requestId,
      turn,
      scopeVersion,
      queue,
      sideChatId,
      analystSessionId: principalOf(request).analystSessionId,
      imageModels: service.imageModels,
    });
    // A chat that is worked on again belongs back in the lists.
    return views.detail(task.archivedAt ? await store.setArchived(task.id, false) : posted);
  });

  api.post("/tasks/:id/messages/queue", async (request) => {
    const task = await ownTask(request);
    const input = parse(queuedMessageActionSchema, request.body);
    requireConversation(task);
    if (input.action !== "remove") requireOwnChat(task);
    return views.detail(
      await store.actOnQueuedMessage(
        task.id,
        input,
        principalOf(request).analystSessionId,
        service.imageModels,
      ),
    );
  });
}
