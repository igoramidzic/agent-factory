import type { JiraWrite } from "../jira-plugin";
import type { PublicationClaim, PublicationUpdate } from "./publication";
import type { DraftContent, Edits } from "../pipeline/drafts";
import type { WorkspaceEnvironment, WorkspaceRoute } from "../api-contract";
import { z } from "zod";
import {
  executionOutputSchema,
  setupProgressSchema,
  copyingSchema,
  serviceProgressSchema,
  executionResultSchema,
  commitShaSchema,
  type ExecutionCommand,
  type RepositoryRevision,
  type ConversationTiming,
  type FileCitation,
  type ExecutionResult,
} from "../api-contract";
import type { Repo } from "../domain";
import type { ModelUsage } from "../agent/loop";

export interface ExecutionRequest {
  baseline?: boolean;
  proposal?: DraftContent;
  edit?: Edits;
  draftRevision?: string;
  digest?: string;
  toolCallId: string;
  operation: ExecutionCommand;
  revision: RepositoryRevision;
}
export interface JiraProposals {
  connectionId: string;
  site: string;
  writes: JiraWrite[];
}

export interface ExecutionCheckpoint {
  /** Only the API can opt a queued shell operation into a shared-identity dev job. */
  devProcessCommand?: true;
  jiraProposals?: JiraProposals;
  baseline?: boolean;
  draftRevision?: string;
  digest?: string;
  edit?: Edits;
  proposal?: DraftContent;
  editAllowed?: boolean;
  /** Pi steps already consumed this turn. Older checkpoints only recorded timings. */
  steps?: number;
  headSha?: string;
  through: number;
  startedAt: number;
  usage: ModelUsage;
  timing: ConversationTiming;
  citations: FileCitation[];
}
export interface ExecutionReceipt extends ExecutionRequest {
  headSha?: string;
  turn: number;
  result: ExecutionResult;
  completedAt: number;
}
export interface ExecutionClaim extends ExecutionRequest {
  devProcessCommand?: true;
  draft?: DraftContent;
  proposal?: DraftContent;
  id: string;
  taskId: string;
  requesterId: string;
  repo: Repo;
  environment?: WorkspaceEnvironment;
  workspaceRoute?: WorkspaceRoute;
  lease: string;
}
export const executionUpdateSchema = z.discriminatedUnion("phase", [
  z.object({ phase: z.enum(["heartbeat", "checkout", "reused"]) }),
  setupProgressSchema,
  copyingSchema,
  serviceProgressSchema,
  z.object({ phase: z.literal("running"), actualSha: commitShaSchema }),
  executionOutputSchema.extend({
    phase: z.literal("output"),
    batch: z.number().int().min(1).max(32),
  }),
  z.object({ phase: z.literal("progress"), step: z.enum(["restoring", "editing", "capturing"]) }),
  z.object({
    phase: z.literal("finish"),
    result: executionResultSchema,
    captured: z.string().optional(),
  }),
]);
export type ExecutionUpdate = z.infer<typeof executionUpdateSchema>;
/** The dev process shares the runner identity. Only trusted, writable GitLab
 * projects with an exact path match can opt in. Honor explicit offline environments. */
export function allowsDevProcessCommand(
  projects: string[],
  repo: (Pick<Repo, "slug" | "scmProvider"> & { readOnly?: boolean }) | null | undefined,
  environment?: Pick<WorkspaceEnvironment, "dependencyAccess"> | null,
) {
  return (
    !!repo &&
    repo.scmProvider === "gitlab" &&
    !repo.readOnly &&
    projects.includes(repo.slug) &&
    environment?.dependencyAccess !== "offline"
  );
}

export function isDevProcessCommand(projects: string[] | undefined, claim: ExecutionClaim) {
  return (
    !!projects &&
    claim.devProcessCommand === true &&
    !claim.edit &&
    !claim.proposal &&
    claim.revision.provider === "gitlab" &&
    allowsDevProcessCommand(projects, claim.repo, claim.environment)
  );
}

export interface BoxLimits {
  devProcessRepos?: string[];
  /** Omission is the legacy managed runner. An explicit empty list declines private work. */
  workspaceRoutes?: WorkspaceRoute[];
  environments?: boolean;
  drafts?: boolean;
  /** Only GitLab edit batches and hosted publication, never commands. */
  gitlabDraftsOnly?: boolean;
  publication?: boolean;
  publicationRecovery?: boolean;
  max: number;
  perUser: number;
}
export interface WorkClaim {
  id: string;
  execution?: ExecutionClaim;
  publication?: PublicationClaim;
}
export interface ExecutionStore {
  publicationUpdate?(
    taskId: string,
    workerId: string,
    lease: string,
    update: PublicationUpdate,
  ): Promise<boolean>;
  claimWork(workerId: string, leaseMs: number, limits: BoxLimits): Promise<WorkClaim | null>;
  executionUpdate(
    taskId: string,
    workerId: string,
    lease: string,
    update: ExecutionUpdate,
  ): Promise<"ok" | "cancelled" | "lost" | "access">;
  executionRequester(taskId: string, workerId: string, lease: string): Promise<string | null>;
}
