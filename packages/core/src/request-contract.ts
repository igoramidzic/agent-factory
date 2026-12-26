import { z } from "zod";

/** A repository's pull requests (GitHub) or merge requests (GitLab), as its host lists them. */
export const REQUEST_STATES = ["open", "merged", "closed", "all"] as const;
export type RequestState = (typeof REQUEST_STATES)[number];
export const REQUEST_PAGE_SIZE = 20;

/** `chat`: only the requests of the branch the task published. */
export const REQUEST_SCOPES = ["chat", "repository"] as const;
export type RequestScope = (typeof REQUEST_SCOPES)[number];

/** What a host is asked for. `branch` keeps the requests of one source branch. */
export interface RequestsFilter {
  state: RequestState;
  cursor?: string | undefined;
  branch?: string | undefined;
}

export const repositoryRequestsQuery = z.strictObject({
  state: z.enum(REQUEST_STATES).default("open"),
  scope: z.enum(REQUEST_SCOPES).default("repository"),
  /** `next` of the page before. Opaque: it is the host's own cursor. */
  cursor: z
    .string()
    .max(200)
    .regex(/^[\w+/=:.-]+$/)
    .optional(),
});
export type RepositoryRequestsQuery = z.infer<typeof repositoryRequestsQuery>;

const link = z.url({ protocol: /^https?$/ });
const count = z.number().int().nonnegative();

/** The newest pipeline or check run of the request's head, in the words both hosts share. */
export const REQUEST_CHECKS = [
  "passed",
  "failed",
  "running",
  "pending",
  "canceled",
  "skipped",
  "manual",
] as const;

export const repositoryRequestSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  url: link,
  state: z.enum(["open", "merged", "closed"]),
  draft: z.boolean(),
  /** Null when the account is gone. */
  author: z.string().nullable(),
  sourceBranch: z.string(),
  targetBranch: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  labels: z.array(
    z.object({
      name: z.string(),
      color: z
        .string()
        .regex(/^#[0-9a-f]{6}$/i)
        .optional(),
    }),
  ),
  comments: count,
  approved: z.boolean(),
  checks: z.enum(REQUEST_CHECKS).nullable(),
});
export type RepositoryRequest = z.infer<typeof repositoryRequestSchema>;

export const repositoryRequestsSchema = z.object({
  provider: z.enum(["github", "gitlab"]),
  /** The same list on the host. */
  url: link,
  counts: z.object({ open: count, merged: count, closed: count, all: count }),
  items: z.array(repositoryRequestSchema),
  next: z.string().nullable(),
  /** The branch the task published, when it has one. Its requests are the chat's own. */
  chatBranch: z.string().nullable().optional(),
});
export type RepositoryRequests = z.infer<typeof repositoryRequestsSchema>;

export const requestNumberSchema = z.coerce.number().int().positive().max(2_147_483_647);
/** Long texts are cut here. The host has the rest. */
export const REQUEST_TEXT_LIMIT = 20_000;
const person = z.string().nullable();

/** One request, with what its page on the host opens on. */
export const repositoryRequestDetailSchema = repositoryRequestSchema.extend({
  provider: z.enum(["github", "gitlab"]),
  /** Markdown, as its author wrote it. */
  description: z.string(),
  additions: count.nullable(),
  deletions: count.nullable(),
  files: count.nullable(),
  approvedBy: z.array(z.string()),
  /** The jobs or check runs behind `checks`. */
  runs: z.array(
    z.object({ name: z.string(), status: z.enum(REQUEST_CHECKS), url: link.optional() }),
  ),
  /** Newest last. */
  commits: z.array(
    z.object({ sha: z.string(), title: z.string(), author: person, at: z.string() }),
  ),
  /** What people wrote, newest last. The host's own notes are left out. */
  notes: z.array(z.object({ author: person, body: z.string(), at: z.string() })),
});
export type RepositoryRequestDetail = z.infer<typeof repositoryRequestDetailSchema>;

/** A request's own state on its host, without anything that takes long to read. */
export const requestStatusSchema = repositoryRequestSchema
  .pick({ number: true, title: true, url: true, state: true, draft: true, checks: true })
  .extend({
    additions: count.nullable(),
    deletions: count.nullable(),
    /** The jobs or check runs behind `checks`, without the skipped ones. Absent when unknown. */
    checkCounts: z.object({ passed: count, total: count }).optional(),
  });
export type RequestStatus = z.infer<typeof requestStatusSchema>;

/** A pull or merge request that a chat opened or pushed to. */
export const chatRequestSchema = requestStatusSchema.extend({
  chatId: z.string(),
  provider: z.enum(["github", "gitlab"]),
  /** Its repository's path on the host. */
  repository: z.string(),
  /** Null when neither the host nor the chat can say. */
  title: z.string().nullable(),
  /** Null while its host cannot be read. */
  state: repositoryRequestSchema.shape.state.nullable(),
});
export type ChatRequestDto = z.infer<typeof chatRequestSchema>;
export const chatRequestsSchema = z.object({ requests: z.array(chatRequestSchema) });
export type ChatRequests = z.infer<typeof chatRequestsSchema>;
