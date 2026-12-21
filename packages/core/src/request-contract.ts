import { z } from "zod";

/** A repository's pull requests (GitHub) or merge requests (GitLab), as its host lists them. */
export const REQUEST_STATES = ["open", "merged", "closed", "all"] as const;
export type RequestState = (typeof REQUEST_STATES)[number];
export const REQUEST_PAGE_SIZE = 20;

export const repositoryRequestsQuery = z.strictObject({
  state: z.enum(REQUEST_STATES).default("open"),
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
});
export type RepositoryRequests = z.infer<typeof repositoryRequestsSchema>;
