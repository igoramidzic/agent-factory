import type { JiraWrite } from "../jira-plugin";
import type { RequestReplies } from "../request-activity";
import type { PublicationClaim, PublicationUpdate } from "./publication";
import type { Publication } from "../api-contract";
import { draftContentSchema, type DraftContent, type Edits } from "../pipeline/drafts";
import type { WorkspaceEnvironment, WorkspaceRoute } from "../api-contract";
import { z } from "zod";
import {
  executionOutputSchema,
  setupProgressSchema,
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
  jiraProposals?: JiraProposals;
  requestReplies?: RequestReplies;
  baseline?: boolean;
  draftRevision?: string;
  digest?: string;
  edit?: Edits;
  proposal?: DraftContent;
  editAllowed?: boolean;
  /** A later message was read in this turn. The one that started it decides nothing alone then. */
  steered?: boolean;
  /** Pi steps already consumed this turn. Older checkpoints only recorded timings. */
  steps?: number;
  headSha?: string;
  through: number;
  startedAt: number;
  usage: ModelUsage;
  timing: ConversationTiming;
  citations: FileCitation[];
}
/** A push the agent made in the middle of a turn, which goes on with what came of it. */
export interface PushReceipt {
  toolCallId: string;
  completedAt: number;
  receipt: Pick<
    Publication,
    "phase" | "base" | "message" | "request" | "link" | "commit" | "branch" | "issue" | "sourceHead"
  >;
}
/** One that did not start. "newer": the requester wrote something the turn has not read. */
export interface RefusedPush {
  toolCallId: string;
  refused: "newer" | { reason: string };
}
export interface ExecutionReceipt extends ExecutionRequest {
  /** The name of its repository, when the chat works in another one now. */
  elsewhere?: string;
  headSha?: string;
  turn: number;
  result: ExecutionResult;
  completedAt: number;
}
export interface ExecutionClaim extends ExecutionRequest {
  /** The store will save what this command leaves in the checkout as the next draft. */
  capture?: true;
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
  z.object({ phase: z.literal("running"), actualSha: commitShaSchema }),
  executionOutputSchema.extend({
    phase: z.literal("output"),
    batch: z.number().int().min(1).max(32),
  }),
  z.object({ phase: z.literal("progress"), step: z.enum(["restoring", "editing", "capturing"]) }),
  z.object({
    phase: z.literal("finish"),
    result: executionResultSchema,
    /** Digest of the replayed edit proposal. */
    captured: z.string().optional(),
    /** Files a command changed in the chat's workspace, saved as the next draft. */
    draft: draftContentSchema.optional(),
  }),
]);
export type ExecutionUpdate = z.infer<typeof executionUpdateSchema>;
/** How much chat work the service runs at once. */
export interface BoxLimits {
  max: number;
  perUser: number;
  /** False where the claiming process has no boxes: it takes edits and publication only. */
  commands?: boolean;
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
