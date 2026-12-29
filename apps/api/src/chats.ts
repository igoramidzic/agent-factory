/** Starting, listing and reading chats, and everything about one but its messages and drafts. */

import {
  archiveTaskRequestSchema,
  attachmentProblem,
  chatFileSchema,
  documentQuerySchema,
  eventsQuerySchema,
  listArtifactsQuerySchema,
  parseState,
  renameTaskRequestSchema,
  ROUTES,
  setChatRepositoriesSchema,
  TERMINAL_STATUSES,
  type Artifact,
  type EventsResponse,
  type ListArtifactsResponse,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Catalog } from "./catalog";
import { toEventDto } from "./dto";
import { HttpError } from "./errors";
import { idParams, parse, principalOf, userOf } from "./http";
import type { Launcher } from "./launch";
import { chatBody } from "./messages";
import type { Service } from "./service";
import type { TaskViews } from "./task-views";

const fileParams = z.object({ seq: z.coerce.number().int().positive() });
const documentParams = z.object({ documentId: z.uuid() });
const artifactCursor = z.tuple([z.iso.datetime({ precision: 6 }), z.uuid()]);

export function registerChats(
  api: FastifyInstance,
  { store, ownTask }: Service,
  catalog: Catalog,
  launcher: Launcher,
  views: TaskViews,
) {
  api.post(ROUTES.conversations, chatBody, async (request, reply) => {
    const { task, created } = await launcher.startChat(principalOf(request), request.body);
    return reply.status(created ? 201 : 200).send(task);
  });
  api.post(ROUTES.tasks, async (request, reply) => {
    const { task, created } = await launcher.startTask(principalOf(request), request.body);
    return reply.status(created ? 201 : 200).send(task);
  });
  api.get(ROUTES.tasks, (request) => views.list(userOf(request), request.query));
  api.get(ROUTES.chatSearch, (request) => views.search(userOf(request), request.query));
  api.get("/tasks/:id", async (request) => views.detail(await ownTask(request)));

  api.put("/conversations/:id/repositories", async (request) => {
    const task = await ownTask(request);
    const { workflow, reviewOnly, setupEnvironment, scopeVersion = 0 } = task.options;
    if (workflow !== "conversation" || reviewOnly)
      throw new HttpError(404, "not_found", "No such chat.");
    if (setupEnvironment)
      throw new HttpError(409, "conflict", "Start a new setup chat to change repositories.");
    const { version, repositories, expected } = parse(setChatRepositoriesSchema, request.body);
    if (!TERMINAL_STATUSES.includes(task.status) || scopeVersion !== version)
      throw new HttpError(
        409,
        "conflict",
        "Wait for the chat to finish and review the latest repositories.",
      );
    const user = task.requesterId;
    const available = await catalog.repositoriesOf(user);
    const primary = catalog.select(available, repositories[0]!);
    if (task.repoId && task.repoId !== primary.id)
      throw new HttpError(409, "conflict", "The working repository cannot change.");
    const context = await catalog.pinAll(
      user,
      catalog.besides(primary, repositories.slice(1), available),
      task.options.contextRepos,
    );
    const { baseBranch } = repositories[0]!;
    const current = parseState(task.state).baseBranch ?? task.options.baseBranch;
    const revision =
      task.repoId && (!baseBranch || baseBranch === current)
        ? undefined
        : await catalog.pin(user, primary, baseBranch);
    if (
      expected &&
      (task.repoId ||
        !revision ||
        primary.readOnly ||
        primary.slug !== expected.slug ||
        primary.scmProvider !== expected.provider ||
        (expected.sha && expected.sha !== revision.sha))
    )
      throw new HttpError(
        409,
        "conflict",
        "The repository or revision changed. Check the latest code before continuing.",
      );
    return views.detail(
      await store.setChatRepositories(user, task.id, {
        version,
        primary,
        contextRepos: context,
        revision,
        expectedTurn: expected?.turn,
      }),
    );
  });

  api.post(ROUTES.chatUploads, { bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => {
    const userId = userOf(request);
    const file = parse(chatFileSchema, request.body);
    // Validate the pixels and content now. Model compatibility and combined
    // limits depend on the final selection and are checked when claiming.
    const problem = attachmentProblem({ kind: "files", files: [file] }, true);
    if (problem) throw new HttpError(422, "invalid_attachment", problem);
    const upload = await store.uploadChatFile(userId, file);
    const discard = () => {
      if (!reply.raw.writableFinished)
        void store
          .discardChatUpload(userId, upload.id)
          .catch(() => request.log.warn("Could not discard cancelled upload"));
    };
    if (reply.raw.destroyed) discard();
    else reply.raw.once("close", discard);
    return reply.status(201).send(upload);
  });
  api.delete("/chat-uploads/:id", async (request) => {
    await store.discardChatUpload(userOf(request), parse(idParams, request.params).id);
    return { ok: true };
  });

  api.get("/tasks/:id/events", async (request): Promise<EventsResponse> => {
    const task = await ownTask(request);
    const { after, limit } = parse(eventsQuerySchema, request.query);
    return { events: (await store.listEvents(task.id, after, limit)).map(toEventDto) };
  });
  api.get("/tasks/:id/messages/:seq/files", async (request) => {
    const task = await ownTask(request);
    const files = await store.messageFiles(task.id, parse(fileParams, request.params).seq);
    if (!files) throw new HttpError(404, "not_found", "Attachment previews are unavailable.");
    return files;
  });
  api.get("/tasks/:id/documents", async (request) =>
    store.documents.list((await ownTask(request)).id),
  );
  api.get("/tasks/:id/documents/:documentId", async (request) => {
    const task = await ownTask(request);
    const { documentId: id } = parse(documentParams, request.params);
    const { version } = parse(documentQuerySchema, request.query);
    const document = await store.documents.read(task.id, { id }, version);
    if (!document) throw new HttpError(404, "not_found", "No such document.");
    return document;
  });

  api.get(ROUTES.artifacts, async (request): Promise<ListArtifactsResponse> => {
    const { cursor, ...filter } = parse(listArtifactsQuerySchema, request.query);
    const [updatedAt, id] = cursor === undefined ? [] : parse(artifactCursor, cursor.split("|"));
    const { artifacts, next } = await store.documents.listForUser(userOf(request), {
      ...filter,
      ...(updatedAt && id && { after: { updatedAt, id } }),
    });
    return { artifacts, nextCursor: next && `${next.updatedAt}|${next.id}` };
  });
  api.get("/artifacts/:id", async (request): Promise<Artifact> => {
    const { id } = parse(idParams, request.params);
    const artifact = await store.documents.findForUser(userOf(request), id);
    if (!artifact) throw new HttpError(404, "not_found", "No such document.");
    return artifact;
  });

  api.post("/tasks/:id/cancel", async (request) => {
    const task = await ownTask(request);
    return views.detail(await store.requestCancel(task.id));
  });
  api.post("/tasks/:id/archive", async (request) => {
    const task = await ownTask(request);
    const { archived } = parse(archiveTaskRequestSchema, request.body);
    return views.detail(await store.setArchived(task.id, archived));
  });
  api.post("/tasks/:id/title", async (request) => {
    const task = await ownTask(request);
    const { title } = parse(renameTaskRequestSchema, request.body);
    return views.detail(await store.renameTask(task.id, title));
  });
  api.delete("/tasks/:id", async (request) => {
    const task = await ownTask(request);
    await store.deleteTask(task.id);
    return { ok: true };
  });
}
