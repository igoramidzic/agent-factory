import type { WorkspaceEnvironment, WorkspaceRoute } from "../api-contract";
import { z } from "zod";
import {
  publicationProgressSchema,
  publicationEvidenceSchema,
  setupFailureSchema,
  type Publication,
} from "../api-contract";
import type { Repo, Effort } from "../domain";
import type { DraftContent } from "../pipeline/drafts";
import type { PullRequestInfo } from "./scm";

export interface PublicationClaim {
  lease: string;
  action: Publication;
  repo: Repo;
  environment?: WorkspaceEnvironment;
  workspaceRoute?: WorkspaceRoute;
  draft: DraftContent;
  reviewer?: string;
  effort?: Effort;
}
export const publicationUpdateSchema = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal("heartbeat"), progress: publicationProgressSchema.optional() }),
  z.object({ phase: z.enum(["pushing", "pushed", "creating", "rejected"]) }),
  z.object({ phase: z.literal("verified"), evidence: publicationEvidenceSchema }),
  z.object({
    phase: z.literal("published"),
    link: z
      .object({ number: z.number().int().positive(), url: z.url({ protocol: /^https?$/ }) })
      .optional(),
  }),
  z.object({
    phase: z.literal("halt"),
    setup: z
      .object({ target: z.enum(["base", "candidate"]), failure: setupFailureSchema })
      .optional(),
    issue: z.enum([
      "conflict",
      "access",
      "infrastructure",
      "incomplete",
      "policy",
      "interrupted",
      "unknown",
    ]),
  }),
]);
export type PublicationUpdate = z.infer<typeof publicationUpdateSchema>;

export interface PublicationTransport {
  identity(): Promise<{ account: string; repository: string; identity: string }>;
  head(branch: string): Promise<string | null>;
  /** Build in a disposable bare object database. Push only after the caller's durable fence. */
  build(
    action: Publication,
    draft: DraftContent,
    signal: AbortSignal,
    push?: (commit: string, tree: string) => Promise<void>,
  ): Promise<{ commit: string; tree: string; diff: string }>;
  requests?(branch: string): Promise<(PullRequestInfo & { body: string })[]>;
  create?(action: Publication): Promise<"sent" | "rejected">;
}
