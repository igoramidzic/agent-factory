import type {
  ExecutionCommand,
  ExecutionCheckpoint,
  ExecutionPayload,
  ExecutionResult,
  RepositoryRevision,
  InputAnswer,
  InputKind,
  InputOption,
  InputRequest,
  Repo,
  Task,
  TaskEvent,
  TaskEventType,
  TaskOptions,
  TaskPhase,
  TaskResult,
  TaskStatus,
  WorkspaceRoute,
  Tla,
  TlaSettings,
  User,
} from "@af/core";

export interface ExecutionRow {
  id: string;
  task_id: string;
  turn: number;
  tool_call_id: string;
  requester_id: string;
  repo_id: string;
  slug: string;
  revision: RepositoryRevision;
  operation: ExecutionCommand;
  checkpoint: ExecutionCheckpoint;
  phase: ExecutionPayload["phase"];
  lease: string;
  worker_id: string;
  batch: number;
  result: ExecutionResult;
  completed_at: Date;
}
export function executionIdentity(row: ExecutionRow) {
  return {
    executionId: row.id,
    ...(row.checkpoint.baseline
      ? { baseline: true }
      : { digest: row.checkpoint.digest, draftRevision: row.checkpoint.draftRevision }),
    turn: row.turn,
    messageId: "answer-" + row.turn,
    toolCallId: row.tool_call_id,
    revision: row.revision,
  };
}

export interface TaskRow {
  /** Internal only. Never project into Task, events, transcripts or runner payloads. */
  analyst_session_id: string | null;
  project_id: string | null;
  environment: Task["environment"] | null;
  workspace_route: WorkspaceRoute;
  archived_at: Date | null;
  parent_task_id: string | null;
  agent_name: string | null;
  agent_ordinal: number | null;
  /** Internal only. A finished turn's report, waiting to be handed to the parent. */
  agent_report: AgentReport | null;
  publication_id: string | null;
  execution_id: string | null;
  id: string;
  requester_id: string;
  tla_id: string | null;
  repo_id: string | null;
  prompt: string;
  title: string;
  status: TaskStatus;
  phase: TaskPhase;
  options: TaskOptions;
  state: unknown;
  result: TaskResult | null;
  error: string | null;
  cancel_requested: boolean;
  warm_until: Date | null;
  warm_expires_at: Date | null;
  warm_extensions: number;
  warm_runner_id: string | null;
  attempts: number;
  created_at: Date;
  updated_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

/** `wake` is false for a turn the requester drove: the parent reads it on its next turn. */
export interface AgentReport {
  turn: number;
  outcome: "completed" | "failed" | "cancelled";
  text: string;
  wake: boolean;
}

export function mapTask(row: TaskRow): Task {
  const now = Date.now();
  return {
    ...(row.status !== "running" &&
      row.status !== "queued" &&
      row.warm_until &&
      row.warm_until.getTime() > now &&
      row.warm_expires_at &&
      row.warm_expires_at.getTime() > now && {
        warmExpiresAt: row.warm_expires_at.toISOString(),
        warmExtensions: row.warm_extensions,
        ...(row.warm_runner_id && { warmRunnerId: row.warm_runner_id }),
      }),
    id: row.id,
    requesterId: row.requester_id,
    ...(row.project_id && { projectId: row.project_id }),
    ...(row.environment && { environment: row.environment }),
    ...(row.options.workflow === "conversation" && { workspaceRoute: row.workspace_route }),
    ...(row.archived_at && { archivedAt: row.archived_at }),
    ...(row.parent_task_id &&
      row.agent_name !== null && {
        agent: {
          parentId: row.parent_task_id,
          name: row.agent_name,
          ordinal: row.agent_ordinal ?? 0,
        },
      }),
    tlaId: row.tla_id,
    repoId: row.repo_id,
    prompt: row.prompt,
    title: row.title,
    status: row.status,
    phase: row.phase,
    options: row.options,
    state: row.state ?? null,
    result: row.result ?? null,
    error: row.error,
    cancelRequested: row.cancel_requested,
    attempts: row.attempts,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export interface EventRow {
  seq: string;
  task_id: string;
  type: TaskEventType;
  payload: Record<string, unknown>;
  created_at: Date;
}

export function mapEvent(row: EventRow): TaskEvent {
  return {
    // bigserial arrives as a string; sequence values stay far below 2^53.
    seq: Number(row.seq),
    taskId: row.task_id,
    type: row.type,
    payload: row.payload,
    createdAt: row.created_at,
  };
}

export interface InputRow {
  id: string;
  task_id: string;
  kind: InputKind;
  question: string;
  options: InputOption[];
  details: unknown;
  status: InputRequest["status"];
  answer: InputAnswer | null;
  created_at: Date;
  answered_at: Date | null;
}

export function mapInput(row: InputRow): InputRequest {
  return {
    id: row.id,
    taskId: row.task_id,
    kind: row.kind,
    question: row.question,
    options: row.options,
    details: row.details ?? null,
    status: row.status,
    answer: row.answer ?? null,
    createdAt: row.created_at,
    answeredAt: row.answered_at,
  };
}

export interface TlaRow {
  id: string;
  key: string;
  name: string;
  description: string;
  settings: Partial<TlaSettings>;
}

export function mapTla(row: TlaRow): Tla {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    settings: {
      ...row.settings,
      scmProvider: row.settings.scmProvider ?? "gitlab",
      submission: row.settings.submission ?? "members",
    },
  };
}

export interface RepoRow {
  id: string;
  tla_id: string;
  tla_key: string;
  name: string;
  slug: string;
  scm_provider: string;
  description: string;
  aliases: string[];
  default_branch: string | null;
  setup: string[] | null;
  verify: string[] | null;
  sandbox_image: string | null;
  read_only: boolean;
}

export function mapRepo(row: RepoRow): Repo {
  return {
    id: row.id,
    tlaId: row.tla_id,
    tlaKey: row.tla_key,
    name: row.name,
    slug: row.slug,
    scmProvider: row.scm_provider,
    description: row.description,
    aliases: row.aliases,
    ...(row.default_branch !== null && { defaultBranch: row.default_branch }),
    ...(row.setup !== null && { setup: row.setup }),
    ...(row.verify !== null && { verify: row.verify }),
    ...(row.sandbox_image !== null && { sandboxImage: row.sandbox_image }),
    readOnly: row.read_only,
  };
}

export interface UserRow {
  id: string;
  email: string;
  display_name: string;
  is_admin: boolean;
  scm_logins: Record<string, string>;
}

export function mapUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    isAdmin: row.is_admin,
    scmLogins: row.scm_logins,
  };
}

/** SQL NULL for absent values, JSON text otherwise (so a JSON `null` never lands in jsonb). */
export function toJson(value: unknown): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value);
}
