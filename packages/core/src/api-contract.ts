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
  z.object({
    kind: z.literal("branch"),
    branch: z.string(),
    commit: z.string(),
    url: z.string().nullable(),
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

/** A sandbox container on the machine the factory runs on. */
export const sandboxSchema = z.object({
  /** The container's name. */
  id: z.string(),
  image: z.string(),
  /** The runtime's word for its state: `running`, `exited`, ... */
  status: z.string(),
  createdAt: z.string().nullable(),
  /** The task it serves, when the caller may see that task. */
  task: z.object({ id: z.string(), title: z.string(), status: taskSchema.shape.status }).nullable(),
  /** Null when the runtime could not say. */
  cpuPercent: z.number().nullable(),
  memUsedMb: z.number().nullable(),
  memLimitMb: z.number().nullable(),
});
export type SandboxDto = z.infer<typeof sandboxSchema>;

export const sandboxesResponseSchema = z.object({
  /** The container CLI in use: `podman` or `docker`. */
  runtime: z.string(),
  sandboxes: z.array(sandboxSchema),
});
export type SandboxesResponse = z.infer<typeof sandboxesResponseSchema>;

// ---------------------------------------------------------------------------
// GitLab on a local factory: what the token can reach, and which of it is in use
// ---------------------------------------------------------------------------

export const gitlabProjectSchema = z.object({
  /** The project path, `group/subgroup/name`. */
  slug: z.string(),
  description: z.string(),
  /** Null for an empty project. */
  defaultBranch: z.string().nullable(),
  url: z.string(),
  /** The token's role on it: `developer`, `reporter`, ... */
  role: z.string(),
  /** False: the factory could read it but not push a branch (role too low, or archived). */
  canPush: z.boolean(),
  archived: z.boolean(),
  /** `added`: added from this list. `catalog`: listed in the catalog file. */
  state: z.enum(["available", "added", "catalog"]),
});
export type GitLabProjectDto = z.infer<typeof gitlabProjectSchema>;

export const gitlabStatusSchema = z.object({
  /** The instance the factory talks to. */
  url: z.string(),
  hasToken: z.boolean(),
  /** Whose token it is. Null when there is none or GitLab refused it. */
  account: z.object({ login: z.string(), name: z.string() }).nullable(),
  /** Null where GitLab does not say. */
  token: z
    .object({ name: z.string(), scopes: z.array(z.string()), expiresAt: z.string().nullable() })
    .nullable(),
  /** Why the connection does not work, in words. Null when it does. */
  problem: z.string().nullable(),
  /** Things that work for now but need a look. */
  warnings: z.array(z.string()),
  /** Projects the token's account is a member of, most recently active first. */
  projects: z.array(gitlabProjectSchema),
  /** Every repository a task can be given now, and where it comes from. */
  repos: z.array(
    z.object({
      /** How to name it: `KEY/name`. */
      ref: z.string(),
      slug: z.string(),
      provider: z.string(),
      /** `file`: the catalog file. `added`: added from the project list. */
      source: z.enum(["file", "added"]),
    }),
  ),
  /** The catalog file, for saying where `file` repositories are edited. Null: none. */
  catalogPath: z.string().nullable(),
});
export type GitLabStatusResponse = z.infer<typeof gitlabStatusSchema>;

export const gitlabRepoRequestSchema = z.object({
  slug: z.string().trim().min(1).max(500),
  /** True: tasks may use the project. False: take it out again. */
  added: z.boolean(),
});
export type GitLabRepoRequest = z.infer<typeof gitlabRepoRequestSchema>;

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

/** Signing in with a GitLab access token: see AF_GITLAB_SIGNIN. */
export const gitlabLoginRequestSchema = z.object({ token: z.string().min(8).max(500) });
export const gitlabLoginResponseSchema = z.object({
  /** The Agent Factory API token. Shown once. */
  token: z.string(),
  user: z.object({ id: z.string(), email: z.string(), displayName: z.string() }),
  /** The GitLab username the token belongs to. */
  login: z.string(),
});
export type GitLabLoginResponse = z.infer<typeof gitlabLoginResponseSchema>;

/** Signing in through GitLab's OAuth: see AF_GITLAB_OAUTH_CLIENT_ID. */
export const gitlabOAuthConfigSchema = z.object({
  /** The GitLab instance, without a trailing slash. */
  url: z.string(),
  clientId: z.string(),
  scope: z.string(),
});
export type GitLabOAuthConfig = z.infer<typeof gitlabOAuthConfigSchema>;

/** What GitLab sent the browser back with, and the PKCE verifier the browser kept. */
export const gitlabOAuthLoginRequestSchema = z.object({
  code: z.string().min(1).max(2000),
  codeVerifier: z.string().min(43).max(128),
  redirectUri: z.string().url().max(2000),
});
export type GitLabOAuthLoginRequest = z.infer<typeof gitlabOAuthLoginRequestSchema>;

/** Signing in with a company identity provider (OpenID Connect): see AF_OIDC_ISSUER. */
export const oidcConfigSchema = z.object({
  authorizationEndpoint: z.string(),
  clientId: z.string(),
  scope: z.string(),
});
export type OidcConfig = z.infer<typeof oidcConfigSchema>;

export const oidcLoginRequestSchema = gitlabOAuthLoginRequestSchema.extend({
  /** Sent to the provider with the sign-in; its ID token must carry it back. */
  nonce: z.string().min(16).max(200),
});
export type OidcLoginRequest = z.infer<typeof oidcLoginRequestSchema>;

/** The factory's token for someone the provider signed in; `login` is their email. */
export const oidcLoginResponseSchema = gitlabLoginResponseSchema;
export type OidcLoginResponse = GitLabLoginResponse;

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
 * Routes (all under /v1; with token auth they require `Authorization: Bearer <token>`):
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
 *   POST /tasks/:id/messages      -> TaskDetailDto        body: SendMessageRequest. On a task
 *                                    that has stopped (completed, failed, cancelled): a follow-up,
 *                                    the agent picks the conversation up again on the same
 *                                    branch. On a queued or running task: steering, the agent is
 *                                    given the message in the middle of its work. 409 while the
 *                                    task waits for an answer (answer with /reply instead).
 *   POST /tasks/:id/cancel        -> TaskDetailDto
 *   DELETE /tasks/:id             -> { ok: true }         removes the task and its history. 409
 *                                    while it is running (cancel it first). Pull requests and
 *                                    branches it opened are not touched.
 *   GET  /sandboxes               -> SandboxesResponse    the factory's containers. 404 where its
 *                                    sandboxes are not containers the API can see
 *   DELETE /sandboxes/:id         -> { ok: true }         kills the container; a task still
 *                                    running in it is cancelled
 *   GET  /gitlab                  -> GitLabStatusResponse query: search. Whether the GitLab
 *                                    token works, whose it is, and the projects it can reach.
 *                                    404 where the factory is not a local one.
 *   PUT  /gitlab/repos            -> { ok: true }         body: GitLabRepoRequest. Adds a project
 *                                    to the caller's repositories, or takes it out.
 *   GET  /connections             -> ConnectionsResponse  the caller's source-control accounts
 *   POST /connections/:provider/sync -> ConnectionDto     re-read which repositories the caller
 *                                    has given the factory. 409 `reauth_required` when the
 *                                    stored credential no longer works (sign in again).
 *   POST /auth/logout             -> { ok: true }         revokes the token the request came with
 *
 * Unauthenticated:
 *   GET  /health                 -> { ok: true }
 *   POST /v1/auth/device          -> DeviceLoginResponse  start a sign-in from a terminal. 404
 *                                    `signin_disabled` when the server has no sign-in configured.
 *   POST /v1/auth/device/poll     -> DevicePollResponse   body: { deviceCode }. 403
 *                                    `signup_not_allowed`, 410 `expired`, 403 `denied`.
 *   POST /v1/auth/gitlab          -> GitLabLoginResponse  body: { token }, a GitLab access token.
 *   GET  /v1/auth/gitlab/oauth    -> GitLabOAuthConfig    404 `signin_disabled` without an OAuth app.
 *   POST /v1/auth/gitlab/oauth    -> GitLabLoginResponse  body: GitLabOAuthLoginRequest.
 *   GET  /v1/auth/oidc            -> OidcConfig           404 `signin_disabled` without AF_OIDC_ISSUER.
 *   POST /v1/auth/oidc            -> OidcLoginResponse    body: OidcLoginRequest.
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
  authGitlab: "/auth/gitlab",
  authGitlabOAuth: "/auth/gitlab/oauth",
  authOidc: "/auth/oidc",
  authLogout: "/auth/logout",
  connections: "/connections",
  connectionSync: (provider: string) => `/connections/${encodeURIComponent(provider)}/sync`,
  gitlab: "/gitlab",
  gitlabRepos: "/gitlab/repos",
  sandboxes: "/sandboxes",
  sandbox: (id: string) => `/sandboxes/${encodeURIComponent(id)}`,
} as const;
