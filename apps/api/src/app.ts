/**
 * The one public API. Every client (CLI, MCP server, chat bots later) talks to
 * these routes and nothing else; the contract lives in @af/core/api-contract.
 */

import {
  API_PREFIX,
  StoreError,
  TASK_STATUSES,
  createTaskRequestSchema,
  eventsQuerySchema,
  listTasksQuerySchema,
  replyRequestSchema,
  sendMessageRequestSchema,
  validateEscalationAnswer,
  type AuthProvider,
  type CatalogResponse,
  type DirectoryStore,
  type ErrorResponse,
  type EscalationDetails,
  type EventsResponse,
  type InputAnswer,
  type InputRequest,
  type ListTasksResponse,
  type MeResponse,
  type Principal,
  type Task,
  type TaskDetailDto,
  type TaskStatus,
  type TaskStore,
} from "@af/core";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { z } from "zod";
import { NameLookup, toEventDto, toInputDto, toTaskDto } from "./dto";
import { EventHub } from "./events";

export interface AppOptions {
  store: TaskStore & DirectoryStore;
  auth: AuthProvider;
  logLevel?: string;
  /** How often an idle stream sends a keep-alive comment and re-checks for events. */
  pingIntervalMs?: number;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const STREAM_BATCH = 500;
const TITLE_LENGTH = 80;
const idParams = z.object({ id: z.uuid() });

function titleOf(prompt: string): string {
  const firstLine = prompt.trim().split("\n", 1)[0]!.trim();
  return firstLine.length <= TITLE_LENGTH ? firstLine : `${firstLine.slice(0, TITLE_LENGTH - 1)}…`;
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ` : "") + issue.message)
    .join("; ");
  throw new HttpError(400, "invalid_request", message);
}

function parseStatuses(raw: string | undefined): TaskStatus[] | undefined {
  if (!raw) return undefined;
  const known: readonly string[] = TASK_STATUSES;
  const statuses = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const unknown = statuses.filter((status) => !known.includes(status));
  if (unknown.length > 0) {
    throw new HttpError(
      400,
      "invalid_request",
      `Unknown status "${unknown.join(", ")}". Known: ${TASK_STATUSES.join(", ")}.`,
    );
  }
  return statuses as TaskStatus[];
}

function validateAnswer(pending: InputRequest, answer: InputAnswer): string | null {
  if (pending.kind === "escalation") {
    return validateEscalationAnswer(pending.details as EscalationDetails, answer);
  }
  // Repo or pull request confirmation: an option, or free text naming one. Text
  // that names nothing usable is not rejected here: the task answers with a fresh list.
  const freeText =
    pending.kind === "pr_confirmation"
      ? "text giving the pull request number"
      : "text naming the TLA and repo";
  if (answer.choice !== undefined && !pending.options.some((o) => o.id === answer.choice)) {
    const ids = pending.options.map((o) => o.id).join(", ");
    return `Unknown option "${answer.choice}".${ids ? ` Options: ${ids}.` : ""} Or reply with ${freeText}.`;
  }
  if (answer.choice === undefined && answer.text === undefined) {
    return `Reply with an option or with ${freeText}.`;
  }
  return null;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { store, auth } = options;
  const pingIntervalMs = options.pingIntervalMs ?? 15_000;
  const app = Fastify({
    logger: options.logLevel ? { level: options.logLevel } : false,
    forceCloseConnections: true,
  });
  const hub = new EventHub();
  await hub.start(store);
  const openStreams = new Set<() => void>();
  app.addHook("onClose", async () => {
    for (const close of openStreams) close();
    await hub.stop();
  });

  const principals = new WeakMap<FastifyRequest, Principal>();
  const principalOf = (request: FastifyRequest): Principal => {
    const principal = principals.get(request);
    if (!principal) throw new HttpError(401, "unauthorized", "Missing or invalid API token.");
    return principal;
  };

  app.setErrorHandler((error, request, reply) => {
    const send = (status: number, code: string, message: string) =>
      reply.status(status).send({ error: { code, message } } satisfies ErrorResponse);
    if (error instanceof HttpError) return send(error.status, error.code, error.message);
    if (error instanceof StoreError) {
      const status = { not_found: 404, conflict: 409, invalid: 422 }[error.code];
      return send(status, error.code, error.message);
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return send(status, "invalid_request", (error as Error).message);
    }
    request.log.error(error);
    return send(500, "internal", "Internal error.");
  });
  app.setNotFoundHandler((_request, reply) =>
    reply
      .status(404)
      .send({ error: { code: "not_found", message: "Not found." } } satisfies ErrorResponse),
  );

  app.get("/healthz", () => ({ ok: true }));

  /** A task the caller owns. Someone else's task is indistinguishable from a missing one. */
  const ownTask = async (request: FastifyRequest): Promise<Task> => {
    const principal = principalOf(request);
    const params = idParams.safeParse(request.params);
    const task = params.success
      ? await store.getTaskForUser(params.data.id, principal.userId)
      : null;
    if (!task) throw new HttpError(404, "not_found", "No such task.");
    return task;
  };

  const detail = async (task: Task): Promise<TaskDetailDto> => {
    const pending = task.status === "awaiting_input" ? await store.getPendingInput(task.id) : null;
    return {
      ...(await toTaskDto(task, new NameLookup(store))),
      pendingInput: pending ? toInputDto(pending) : null,
    };
  };

  await app.register(
    async (api) => {
      api.addHook("onRequest", async (request) => {
        const principal = await auth.authenticate({ authorization: request.headers.authorization });
        if (!principal) throw new HttpError(401, "unauthorized", "Missing or invalid API token.");
        principals.set(request, principal);
      });

      api.get("/me", (request): MeResponse => {
        const principal = principalOf(request);
        return {
          user: {
            id: principal.userId,
            email: principal.email,
            displayName: principal.displayName,
            isAdmin: principal.isAdmin,
          },
        };
      });

      api.get("/catalog", async (request): Promise<CatalogResponse> => {
        const tlas = await store.listCatalogForUser(principalOf(request).userId);
        return {
          tlas: tlas.map((tla) => ({
            key: tla.key,
            name: tla.name,
            description: tla.description,
            repos: tla.repos.map((repo) => ({
              name: repo.name,
              slug: repo.slug,
              description: repo.description,
              aliases: repo.aliases,
            })),
          })),
        };
      });

      api.post("/tasks", async (request, reply) => {
        const principal = principalOf(request);
        const body = parse(createTaskRequestSchema, request.body);
        const task = await store.createTask({
          requesterId: principal.userId,
          prompt: body.prompt,
          title: titleOf(body.prompt),
          options: {
            ...(body.tla !== undefined && { tlaHint: body.tla }),
            ...(body.repo !== undefined && { repoHint: body.repo }),
            ...(body.baseBranch !== undefined && { baseBranch: body.baseBranch }),
            ...(body.maxReviewRounds !== undefined && { maxReviewRounds: body.maxReviewRounds }),
            ...(body.pr !== undefined && { pullRequest: body.pr }),
          },
        });
        return reply.status(201).send(await detail(task));
      });

      api.get("/tasks", async (request): Promise<ListTasksResponse> => {
        const principal = principalOf(request);
        const query = parse(listTasksQuerySchema, request.query);
        const statuses = parseStatuses(query.status);
        let before: Date | undefined;
        if (query.before !== undefined) {
          before = new Date(query.before);
          if (Number.isNaN(before.getTime())) {
            throw new HttpError(400, "invalid_request", "before: expected an ISO 8601 timestamp.");
          }
        }
        const tasks = await store.listTasksForUser(principal.userId, {
          limit: query.limit,
          ...(statuses && { statuses }),
          ...(before && { before }),
        });
        const names = new NameLookup(store);
        return { tasks: await Promise.all(tasks.map((task) => toTaskDto(task, names))) };
      });

      api.get("/tasks/:id", async (request) => detail(await ownTask(request)));

      api.get("/tasks/:id/events", async (request): Promise<EventsResponse> => {
        const task = await ownTask(request);
        const query = parse(eventsQuerySchema, request.query);
        const events = await store.listEvents(task.id, query.after, query.limit);
        return { events: events.map(toEventDto) };
      });

      api.get("/tasks/:id/events/stream", async (request, reply) => {
        const task = await ownTask(request);
        const query = parse(eventsQuerySchema.pick({ after: true }), request.query);
        // A reconnecting EventSource says where it got to; that beats the query string.
        const lastEventId = Number(request.headers["last-event-id"]);
        let cursor =
          request.headers["last-event-id"] !== undefined &&
          Number.isSafeInteger(lastEventId) &&
          lastEventId >= 0
            ? lastEventId
            : query.after;

        reply.hijack();
        const response = reply.raw;
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        response.write(": connected\n\n");

        // Mutated from callbacks while the loop below is suspended.
        const stream = { closed: false, dirty: false, wake: null as (() => void) | null };
        const poke = () => {
          stream.dirty = true;
          stream.wake?.();
        };
        const close = () => {
          stream.closed = true;
          poke();
        };
        const unsubscribe = hub.subscribe(task.id, poke);
        // The ping doubles as a safety net: it re-reads from the cursor, so an event
        // whose notification was lost (listener reconnect) is delayed, never dropped.
        const ping = setInterval(() => {
          response.write(": ping\n\n");
          poke();
        }, pingIntervalMs);
        openStreams.add(close);
        request.raw.on("close", close);

        try {
          while (!stream.closed) {
            stream.dirty = false;
            for (;;) {
              const events = await store.listEvents(task.id, cursor, STREAM_BATCH);
              for (const event of events) {
                response.write(
                  `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(toEventDto(event))}\n\n`,
                );
                cursor = event.seq;
              }
              if (stream.closed || events.length < STREAM_BATCH) break;
            }
            if (!stream.closed && !stream.dirty) {
              await new Promise<void>((resolve) => {
                stream.wake = resolve;
              });
              stream.wake = null;
            }
          }
        } catch (error) {
          request.log.error(error, "event stream failed");
        } finally {
          clearInterval(ping);
          unsubscribe();
          openStreams.delete(close);
          response.end();
        }
      });

      api.post("/tasks/:id/reply", async (request) => {
        const task = await ownTask(request);
        const body = parse(replyRequestSchema, request.body);
        const pending = await store.getPendingInput(task.id);
        if (!pending) throw new HttpError(409, "conflict", "This task is not waiting for input.");
        if (body.inputId !== undefined && body.inputId !== pending.id) {
          throw new HttpError(409, "conflict", "That question is no longer the pending one.");
        }
        const answer: InputAnswer = {
          ...(body.choice !== undefined && { choice: body.choice }),
          ...(body.text !== undefined && { text: body.text }),
          ...(body.decisions !== undefined && {
            decisions: body.decisions.map((d) => ({
              findingId: d.findingId,
              decision: d.decision,
              ...(d.note !== undefined && { note: d.note }),
            })),
          }),
        };
        const problem = validateAnswer(pending, answer);
        if (problem) throw new HttpError(422, "invalid_answer", problem);
        await store.answerInput(task.id, pending.id, answer);
        return detail((await store.getTask(task.id)) ?? task);
      });

      // A message to the task. Once it has stopped, the message starts its next turn,
      // with everything it already knows. While it works, the message steers the
      // turn in progress: the author reads it at its next step.
      api.post("/tasks/:id/messages", async (request) => {
        const task = await ownTask(request);
        const body = parse(sendMessageRequestSchema, request.body);
        if (task.status === "awaiting_input") {
          throw new HttpError(
            409,
            "conflict",
            "This task is waiting for an answer to its question. Reply to that first.",
          );
        }
        if (task.cancelRequested) {
          throw new HttpError(409, "conflict", "This task is being cancelled.");
        }
        // The store checks again under a lock, against the task as it is then.
        return detail(await store.postMessage(task.id, body.text));
      });

      api.post("/tasks/:id/cancel", async (request) => {
        const task = await ownTask(request);
        return detail(await store.requestCancel(task.id));
      });
    },
    { prefix: API_PREFIX },
  );

  return app;
}
