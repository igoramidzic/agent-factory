/**
 * The one public API, as schemas. The server validates with them and every client
 * (CLI, MCP server, future chat bots) is typed by them.
 */

import { z } from "zod";
import { EVENT_TYPES, INPUT_KINDS, TASK_PHASES, TASK_STATUSES } from "./domain";

export const API_PREFIX = "/v1";

export const createTaskRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(20_000),
  /** Optional hints. With both given and valid, no confirmation is needed. */
  tla: z.string().trim().min(1).optional(),
  repo: z.string().trim().min(1).optional(),
  baseBranch: z.string().trim().min(1).optional(),
  maxReviewRounds: z.number().int().min(1).max(10).optional(),
  /** Work on this existing pull request (its branch is updated; no new PR is opened). */
  pr: z.number().int().positive().optional(),
});
export type CreateTaskRequest = z.infer<typeof createTaskRequestSchema>;

export const inputOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
});

export const inputRequestSchema = z.object({
  id: z.string(),
  kind: z.enum(INPUT_KINDS),
  question: z.string(),
  options: z.array(inputOptionSchema),
  details: z.unknown(),
  status: z.enum(["pending", "answered", "cancelled"]),
  createdAt: z.string(),
});
export type InputRequestDto = z.infer<typeof inputRequestSchema>;

export const taskResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pull_request"),
    url: z.string(),
    number: z.number(),
    branch: z.string(),
    draft: z.boolean(),
    reviewerRequested: z.string().nullable(),
  }),
  z.object({ kind: z.literal("patch"), reason: z.string() }),
  z.object({ kind: z.literal("no_changes"), reason: z.string() }),
]);

export const taskSchema = z.object({
  id: z.string(),
  title: z.string(),
  prompt: z.string(),
  status: z.enum(TASK_STATUSES),
  phase: z.enum(TASK_PHASES),
  tla: z.string().nullable(),
  repo: z.string().nullable(),
  repoSlug: z.string().nullable(),
  result: taskResultSchema.nullable(),
  error: z.string().nullable(),
  reviewRounds: z.number(),
  /** Turns of the conversation so far: 1 for the original request, +1 per follow-up. */
  turns: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type TaskDto = z.infer<typeof taskSchema>;

export const taskDetailSchema = taskSchema.extend({
  /** The question the task is blocked on, when status is `awaiting_input`. */
  pendingInput: inputRequestSchema.nullable(),
});
export type TaskDetailDto = z.infer<typeof taskDetailSchema>;

export const listTasksQuerySchema = z.object({
  status: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().optional(),
});

export const listTasksResponseSchema = z.object({ tasks: z.array(taskSchema) });
export type ListTasksResponse = z.infer<typeof listTasksResponseSchema>;

export const replyRequestSchema = z
  .object({
    /** Defaults to the task's pending request. */
    inputId: z.string().optional(),
    choice: z.string().trim().min(1).optional(),
    text: z.string().trim().min(1).max(10_000).optional(),
    decisions: z
      .array(
        z.object({
          findingId: z.string(),
          decision: z.enum(["fix", "accept"]),
          note: z.string().max(2000).optional(),
        }),
      )
      .optional(),
  })
  .refine((value) => value.choice ?? value.text ?? (value.decisions?.length ? true : undefined), {
    message: "Give a choice, text, or decisions.",
  });
export type ReplyRequest = z.infer<typeof replyRequestSchema>;

/** A follow-up message on a task that has stopped. Starts a new turn. */
export const sendMessageRequestSchema = z.object({
  text: z.string().trim().min(1).max(20_000),
});
export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>;

export const eventSchema = z.object({
  seq: z.number(),
  taskId: z.string(),
  type: z.enum(EVENT_TYPES),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});
export type EventDto = z.infer<typeof eventSchema>;

export const eventsQuerySchema = z.object({
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export const eventsResponseSchema = z.object({ events: z.array(eventSchema) });
export type EventsResponse = z.infer<typeof eventsResponseSchema>;

export const meResponseSchema = z.object({
  user: z.object({
    id: z.string(),
    email: z.string(),
    displayName: z.string(),
    isAdmin: z.boolean(),
  }),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

export const catalogResponseSchema = z.object({
  tlas: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      description: z.string(),
      repos: z.array(
        z.object({
          name: z.string(),
          slug: z.string(),
          description: z.string(),
          aliases: z.array(z.string()),
        }),
      ),
    }),
  ),
});
export type CatalogResponse = z.infer<typeof catalogResponseSchema>;

// ---------------------------------------------------------------------------
// Sign-in and connected accounts
// ---------------------------------------------------------------------------

export const deviceLoginResponseSchema = z.object({
  provider: z.string(),
  /** Secret: the client sends it back when polling and shows it to no one. */
  deviceCode: z.string(),
  userCode: z.string(),
  verificationUri: z.string(),
  expiresIn: z.number(),
  interval: z.number(),
});
export type DeviceLoginResponse = z.infer<typeof deviceLoginResponseSchema>;

export const devicePollRequestSchema = z.object({ deviceCode: z.string().min(1).max(500) });

export const connectionSchema = z.object({
  provider: z.string(),
  login: z.string(),
  /** Where the person chooses which repositories the factory may use. */
  installUrl: z.string(),
  /** How many of their repositories the factory can use right now. */
  repos: z.number(),
  syncedAt: z.string().nullable(),
});
export type ConnectionDto = z.infer<typeof connectionSchema>;

export const devicePollResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending"), interval: z.number().optional() }),
  z.object({
    status: z.literal("granted"),
    /** The Agent Factory API token. Shown once. */
    token: z.string(),
    user: z.object({ id: z.string(), email: z.string(), displayName: z.string() }),
    connection: connectionSchema,
  }),
]);
export type DevicePollResponse = z.infer<typeof devicePollResponseSchema>;

export const connectionsResponseSchema = z.object({ connections: z.array(connectionSchema) });
export type ConnectionsResponse = z.infer<typeof connectionsResponseSchema>;

export const okResponseSchema = z.object({ ok: z.literal(true) });

export const errorResponseSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

/**
 * Routes (all under /v1, all requiring `Authorization: Bearer <token>`):
 *
 *   GET  /me                      -> MeResponse
 *   GET  /catalog                 -> CatalogResponse      TLAs and repos the caller may use
 *   POST /tasks                   -> TaskDetailDto (201)  body: CreateTaskRequest
 *   GET  /tasks                   -> ListTasksResponse    query: status (comma list), limit, before
 *   GET  /tasks/:id               -> TaskDetailDto
 *   GET  /tasks/:id/events        -> EventsResponse       query: after, limit
 *   GET  /tasks/:id/events/stream -> text/event-stream    query: after; honours Last-Event-ID.
 *                                    Each SSE message: `id: <seq>`, `event: <type>`, `data: <EventDto JSON>`.
 *                                    A `: ping` comment is sent every 15 s.
 *   POST /tasks/:id/reply         -> TaskDetailDto        body: ReplyRequest
 *   POST /tasks/:id/messages      -> TaskDetailDto        body: SendMessageRequest. Continues a
 *                                    task that has stopped (completed, failed, cancelled): the
 *                                    agent picks the conversation up again on the same branch and
 *                                    pull request. 409 while the task is queued, running or
 *                                    waiting for an answer (answer with /reply instead).
 *   POST /tasks/:id/cancel        -> TaskDetailDto
 *   DELETE /tasks/:id             -> { ok: true }         removes the task and its history. 409
 *                                    while it is running (cancel it first). Pull requests and
 *                                    branches it opened are not touched.
 *
 *   GET  /connections             -> ConnectionsResponse  the caller's source-control accounts
 *   POST /connections/:provider/sync -> ConnectionDto     re-read which repositories the caller
 *                                    has given the factory. 409 `reauth_required` when the
 *                                    stored credential no longer works (sign in again).
 *   POST /auth/logout             -> { ok: true }         revokes the token the request came with
 *
 * Unauthenticated:
 *   GET  /healthz                 -> { ok: true }
 *   POST /v1/auth/device          -> DeviceLoginResponse  start a sign-in from a terminal. 404
 *                                    `signin_disabled` when the server has no sign-in configured.
 *   POST /v1/auth/device/poll     -> DevicePollResponse   body: { deviceCode }. 403
 *                                    `signup_not_allowed`, 410 `expired`, 403 `denied`.
 * Errors: ErrorResponse with status 400, 401, 404 (also for other users' tasks), 409, 422, and
 * 429 `too_many_tasks` from POST /tasks.
 */
export const ROUTES = {
  me: "/me",
  catalog: "/catalog",
  tasks: "/tasks",
  task: (id: string) => `/tasks/${encodeURIComponent(id)}`,
  events: (id: string) => `/tasks/${encodeURIComponent(id)}/events`,
  eventStream: (id: string) => `/tasks/${encodeURIComponent(id)}/events/stream`,
  reply: (id: string) => `/tasks/${encodeURIComponent(id)}/reply`,
  messages: (id: string) => `/tasks/${encodeURIComponent(id)}/messages`,
  cancel: (id: string) => `/tasks/${encodeURIComponent(id)}/cancel`,
  authDevice: "/auth/device",
  authDevicePoll: "/auth/device/poll",
  authLogout: "/auth/logout",
  connections: "/connections",
  connectionSync: (provider: string) => `/connections/${encodeURIComponent(provider)}/sync`,
} as const;
