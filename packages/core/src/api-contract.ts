/**
 * The one public API, as schemas. The server validates with them and every client
 * (CLI, web app, future chat bots) is typed by them.
 */

import { z } from "zod";
import { jiraWriteSchema, jiraIssueKey } from "./jira-plugin";
export type { JiraWrite } from "./jira-plugin";
import { chatTurnSchema, chatIntentSchema } from "./chat";
export * from "./chat";
import { checklistSchema } from "./checklist-contract";
export * from "./checklist-contract";
import type { ChatCommand } from "./skill-contract";
import { planRequest, planSchema } from "./plan-contract";
export * from "./plan-contract";
import { DOCUMENT_KINDS, documentRefSchema, documentSchema } from "./document-contract";
export * from "./document-contract";
export * from "./diagram-contract";
export * from "./share-contract";
export * from "./feedback-contract";
import { memoryUpdateSchema } from "./memory-contract";
export * from "./memory-contract";
import { chatSuggestionSchema, requestReplySchema } from "./suggestion-contract";
export * from "./suggestion-contract";
import { skillDraftRefSchema } from "./skill-contract";
export * from "./skill-contract";
import { proposalOfferSchema } from "./proposal";
export * from "./proposal";
import { EFFORTS, TASK_PHASES, TASK_SOURCES, TASK_STATUSES, type TaskEventType } from "./domain";

export const API_PREFIX = "/v1";

export const pluginIds = ["gitlab", "jira"] as const;
const pluginId = z.enum(pluginIds);
export type PluginId = z.infer<typeof pluginId>;
/** The plugins that a message can call by name, as in @Jira. */
export const mentionablePlugins = ["jira"] as const satisfies PluginId[];
export type MentionablePlugin = (typeof mentionablePlugins)[number];

/** Going through GitLab's OAuth: see AF_GITLAB_OAUTH_CLIENT_ID. */
export const gitlabOAuthConfigSchema = z.object({
  /** The GitLab instance, without a trailing slash. */
  url: z.string(),
  clientId: z.string(),
  scope: z.string(),
});
export type GitLabOAuthConfig = z.infer<typeof gitlabOAuthConfigSchema>;

const pluginStatusSchema = z.object({
  id: pluginId,
  configured: z.boolean(),
  connected: z.boolean(),
  demo: z.literal(true).optional(),
  site: z.url({ protocol: /^https?$/ }).optional(),
  /** Whom they connected as, such as their GitLab username. */
  account: z.string().optional(),
  /** How the browser connects GitLab, where that is configured. */
  oauth: gitlabOAuthConfigSchema.optional(),
});
export type PluginStatus = z.infer<typeof pluginStatusSchema>;
export const pluginsResponseSchema = z.object({ plugins: z.array(pluginStatusSchema) });
export type PluginsResponse = z.infer<typeof pluginsResponseSchema>;
export const connectPluginResponseSchema = z.union([
  z.object({ url: z.url({ protocol: /^https$/, hostname: /^auth\.atlassian\.com$/ }) }),
  z.object({ demo: z.literal(true) }),
]);
export type ConnectPluginResponse = z.infer<typeof connectPluginResponseSchema>;

const pluginActionBase = z.object({
  id: z.uuid(),
  status: z.enum(["pending", "dismissed", "sending", "completed", "rejected", "uncertain"]),
});
export const jiraActionSchema = pluginActionBase.extend({
  plugin: z.literal("jira"),
  site: z.union([z.literal("demo"), z.url({ protocol: /^https$/ })]),
  write: jiraWriteSchema,
  result: z
    .object({
      key: jiraIssueKey,
      url: z.union([z.url({ protocol: /^https$/ }), z.string().regex(/^\/jira\?issue=[1-9]\d*$/)]),
    })
    .nullable(),
});
/** A reply on a pull or merge request, waiting for the requester or already sent. */
export const replyActionSchema = pluginActionBase.extend({
  plugin: z.enum(["github", "gitlab"]),
  site: z.url({ protocol: /^https?$/ }),
  write: requestReplySchema,
  result: z.object({ url: z.url({ protocol: /^https?$/ }).nullable() }).nullable(),
});
export const pluginActionSchema = z.discriminatedUnion("plugin", [
  jiraActionSchema,
  replyActionSchema,
]);
export type PluginAction = z.infer<typeof pluginActionSchema>;

export const pluginCatalog = {
  gitlab: {
    name: "GitLab",
    description: "Work in your projects and open merge requests",
  },
  jira: {
    name: "Jira",
    description: "Search and update issues",
  },
} satisfies Record<PluginId, { name: string; description: string }>;

export interface ComposerMention {
  index: number;
  raw: string;
  title: string;
  plugin?: MentionablePlugin;
  /** The name of the skill the message starts with. */
  skill?: string;
  /** The command it starts with instead. */
  command?: ChatCommand;
}

// Consume a quoted file as a unit so an @ inside its path cannot activate a plugin.
// Adjacent text needs an explicit @[Jira] boundary. Bare names must stand alone
// so emails and file searches like @jira.ts never activate a plugin.
const mentionPattern = /@"((?:[^"\\\r\n]|\\["\\])+)"|@\[([\w-]+)\]|@([\w-]+)/g;

export function isPluginStart(text: string, index: number) {
  return index === 0 || /[\s(]/.test(text[index - 1]!);
}

export function isPluginEnd(text: string, end: number) {
  return /^(?:$|[\s),!?:;]|\.(?:$|\s))/.test(text.slice(end, end + 2));
}

export function composerMentions(text: string): ComposerMention[] {
  const tokens: ComposerMention[] = [];
  for (const match of text.matchAll(mentionPattern)) {
    const [raw, path, explicit, name] = match;
    const index = match.index;
    if (path) {
      tokens.push({ index, raw, title: path.replace(/\\(["\\])/g, "$1") });
    } else if (explicit || (isPluginStart(text, index) && isPluginEnd(text, index + raw.length))) {
      const plugin = mentionablePlugins.find((id) => id === (explicit ?? name)?.toLowerCase());
      if (plugin) tokens.push({ index, raw, title: pluginCatalog[plugin].name, plugin });
    }
  }
  return tokens;
}

/** The `/plan` a message starts with. */
export function planMention(text: string): ComposerMention | undefined {
  if (planRequest(text) === undefined) return;
  const index = text.indexOf("/");
  const raw = text.slice(index, index + "/plan".length);
  return { index, raw, title: raw, command: "plan" };
}

export function mentionsJira(text: string) {
  return composerMentions(text).some((token) => token.plugin === "jira");
}

/** A project on the configured instance. Never accept an arbitrary clone URL or a numeric ID. */
export const gitlabProjectPathSchema = z
  .string()
  .max(500)
  .regex(/^[\w.-]+(?:\/[\w.-]+)+$/)
  .refine((path) => !path.split("/").some((part) => part === "." || part === ".."));

/** Accept only a simple branch name or a full SHA. No git revision expressions. */
export const repositoryRefSchema = z
  .string()
  .min(1)
  .max(250)
  .regex(/^[\w][\w./-]*$/)
  .refine((ref) =>
    ref
      .split("/")
      .every(
        (part) =>
          part &&
          !part.startsWith(".") &&
          !part.endsWith(".") &&
          !part.endsWith(".lock") &&
          !part.includes(".."),
      ),
  );

export const createTaskRequestSchema = z.strictObject({
  /** Stable for retries of one submission. Scoped to the signed-in user. */
  requestId: z.uuid().optional(),
  /** Exact catalog model ID for the chat. */
  model: z.string().min(1).optional(),
  /** Thinking effort for the chat. Omit for the deployment default. */
  effort: z.enum(EFFORTS).optional(),
  prompt: z.string().trim().min(1).max(20_000),
  /** Use the TLA key to disambiguate a repository name. */
  tla: z.string().trim().min(1).optional(),
  /** A catalog selection, or gitlab:group/subgroup/project for a live GitLab lookup. */
  repo: z.string().trim().min(1),
  baseBranch: repositoryRefSchema.optional(),
});
export type CreateTaskRequest = z.infer<typeof createTaskRequestSchema>;

export const chatProjectSchema = z.strictObject({ id: z.uuid(), name: z.string() });
export type ChatProject = z.infer<typeof chatProjectSchema>;
export const saveChatProjectSchema = chatProjectSchema.extend({
  id: z.uuid().optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((name) => !/\p{Cc}/u.test(name)),
});
const chatRepositorySchema = z.strictObject({
  tla: z.string().trim().min(1),
  repo: createTaskRequestSchema.shape.repo,
});
/** With the branch to work from. Absent: the default branch, or the one a chat is on already. */
const branchedRepositorySchema = chatRepositorySchema.extend({
  baseBranch: repositoryRefSchema.optional(),
});
export const commitShaSchema = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
const repositoryIdentity = z.object({
  provider: z.enum(["git", "github", "gitlab"]),
  slug: z.string().min(1),
  sha: commitShaSchema.optional(),
});
const discoveryRepositorySchema = repositoryIdentity.extend({
  ref: chatRepositorySchema.optional(),
  readOnly: z.boolean().optional(),
  description: z.string().optional(),
});
export type DiscoveryRepository = z.infer<typeof discoveryRepositorySchema>;

/** Either a catalog selection or a slot in a specific version of the caller's chat. */
export const repositoryFilesQuerySchema = z.union([
  branchedRepositorySchema,
  z.strictObject({
    taskId: z.uuid(),
    version: z.coerce.number().int().nonnegative(),
    source: z.coerce.number().int().min(0).max(4),
  }),
]);
export type RepositoryFilesQuery = z.infer<typeof repositoryFilesQuerySchema>;
export const repositoryFilesSchema = z.object({
  paths: z.array(z.string().max(480)).max(5000),
  truncated: z.boolean(),
});
export type RepositoryFiles = z.infer<typeof repositoryFilesSchema>;

export const repositoryBranchesQuerySchema = chatRepositorySchema.extend({
  /** Part of the name. */
  search: z.string().trim().max(200).optional(),
});
export type RepositoryBranchesQuery = z.infer<typeof repositoryBranchesQuerySchema>;
export const repositoryBranchesSchema = z.object({
  /** Where work starts when no branch is chosen. */
  default: z.string(),
  /** The latest commits first, where the code host can say. */
  branches: z.array(z.string()),
  /** There are others, which a search finds. */
  more: z.boolean(),
});
export type RepositoryBranches = z.infer<typeof repositoryBranchesSchema>;

export const setChatRepositoriesSchema = z.strictObject({
  expected: repositoryIdentity.extend({ turn: z.int().positive() }).strict().optional(),
  version: z.int().nonnegative(),
  /** A new `baseBranch` is refused where the chat already changed something. */
  repositories: z.array(branchedRepositorySchema).min(1).max(5),
});

const environmentRefSchema = z.strictObject({ id: z.uuid(), version: z.int().positive() });
const distinct = (repos: z.infer<typeof chatRepositorySchema>[]) =>
  new Set(repos.map(({ tla, repo }) => JSON.stringify([tla, repo]))).size === repos.length;
const projectFields = {
  name: saveChatProjectSchema.shape.name,
  /** The toolchain its repositories run in. */
  profile: z.enum(["auto", "node", "dotnet", "python", "rust", "go", "universal"]),
  /** Up to 16,000 characters. Every chat in the project gets them with each message. */
  instructions: z.string().trim().min(1).max(16000).optional(),
};
/**
 * A project as clients from before projects know it, and what a chat was launched with. Those
 * clients refuse a field they do not know, so new ones belong to `projectSchema` alone.
 */
export const workspaceEnvironmentSchema = environmentRefSchema.extend({
  ...projectFields,
  /** Saved by older versions and kept readable. Chat workspaces always reach the network. */
  dependencyAccess: z.enum(["offline", "approved", "public"]).optional(),
  repositories: z
    .array(chatRepositorySchema)
    .min(1)
    .max(5)
    .refine(distinct, "Choose each repository only once."),
});
export type WorkspaceEnvironment = z.infer<typeof workspaceEnvironmentSchema>;
export const saveEnvironmentSchema = workspaceEnvironmentSchema
  .partial({ id: true, version: true })
  .refine(
    ({ id, version }) => (id === undefined) === (version === undefined),
    "Supply both the environment ID and version when updating.",
  );

const projectRepositoriesSchema = z
  .array(chatRepositorySchema)
  .max(5)
  .refine(distinct, "Choose each repository only once.");
/** What a person's chats on one subject share. Private to that person. */
export const projectSchema = z.object({
  id: z.uuid(),
  /** Counts the saves, so an edit made from an old copy is refused. */
  version: z.int().positive(),
  ...projectFields,
  /** Equals, in the order they were added. Empty for a project that needs no code. */
  repositories: projectRepositoriesSchema,
});
export type Project = z.infer<typeof projectSchema>;
/** Replaces the whole project: a field left out goes back to its default. */
export const saveProjectSchema = projectSchema
  .extend({
    id: z.uuid().optional(),
    version: z.int().positive().optional(),
    profile: projectFields.profile.default("auto"),
    repositories: projectRepositoriesSchema.default([]),
  })
  .strict()
  .refine(
    ({ id, version }) => (id === undefined) === (version === undefined),
    "Supply both the project ID and version when updating.",
  );
export type SaveProjectRequest = z.input<typeof saveProjectSchema>;
/** What a save says, with its defaults filled in. */
export type ProjectValues = z.output<typeof saveProjectSchema>;
export const deleteProjectQuerySchema = z.strictObject({
  version: z.coerce.number().int().positive(),
});

/** A distinct route keeps older servers from treating chat prompts as box tasks. */
export const createConversationSchema = createTaskRequestSchema
  .pick({
    prompt: true,
    repo: true,
    tla: true,
    model: true,
    effort: true,
  })
  .extend({
    requestId: z.uuid(),
    /** Empty only when files say it all. */
    prompt: z.string().trim().max(20_000),
    repo: createTaskRequestSchema.shape.repo.optional(),
    contextRepos: z.array(branchedRepositorySchema).max(4).optional(),
    /** The project the chat belongs to. Its instructions reach the chat with every message. */
    projectId: z.uuid().optional(),
    /** From clients before projects: the project to launch, only while it is at this version. */
    environment: environmentRefSchema.optional(),
    setupEnvironment: z.literal(true).optional(),
    turn: chatTurnSchema.optional(),
    baseBranch: repositoryRefSchema.optional(),
  })
  .strict()
  .refine((b) => b.prompt || b.turn?.attachment, "Write a message or attach a file.")
  .refine(
    (b) =>
      !b.setupEnvironment ||
      (["Set up this project", "Set up this environment"].includes(b.prompt) &&
        b.repo &&
        b.tla &&
        !/^gitlab:/i.test(b.repo) &&
        !b.turn &&
        !b.environment &&
        !b.baseBranch),
    "Start project setup with the standard prompt and selected catalog repositories only.",
  )
  .refine(
    (b) => !b.environment || (b.repo && b.tla && !/^gitlab:/i.test(b.repo)),
    "Choose a working repository from the saved environment.",
  )
  .refine(
    (b) =>
      b.repo !== undefined ||
      (!b.tla && !b.baseBranch && !b.contextRepos?.length && (!b.turn || b.turn.intent === "ask")),
    "Select a repository to use repository features.",
  );
export type CreateConversationRequest = z.infer<typeof createConversationSchema>;

/** How a background task from before chats ended. A chat publishes instead, see `publication`. */
export const taskResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pull_request"),
    url: z.string(),
    number: z.number(),
    branch: z.string(),
    draft: z.boolean(),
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

/** Numeric task.log snapshot for the active agent. No conversation content. */
const tokens = z.number().int().nonnegative();
export const agentContextSchema = z.object({
  role: z.enum(["author", "reviewer"]),
  limit: tokens.positive(),
  used: tokens,
  estimated: z.boolean(),
  compacting: z.boolean(),
  instructions: tokens,
  messages: tokens,
  agent: tokens,
  tools: tokens,
});
export type AgentContext = z.infer<typeof agentContextSchema>;

export const eventSchema = z.object({
  seq: z.number(),
  taskId: z.string(),
  /** Any name passes: a newer service sends types that this version does not know, to be ignored. */
  type: z.custom<TaskEventType>((type) => typeof type === "string"),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});
export type EventDto = z.infer<typeof eventSchema>;

export const repositoryRevisionSchema = z.object({
  provider: z.enum(["git", "github", "gitlab"]),
  ref: repositoryRefSchema,
  sha: commitShaSchema,
});
export type RepositoryRevision = z.infer<typeof repositoryRevisionSchema>;
export const fileCitationSchema = z
  .object({
    repository: z.string().optional(),
    /** Where the chat has that repository, when it has several. The file is named by its path there. */
    folder: z.string().optional(),
    discovery: discoveryRepositorySchema.optional(),
    path: z.string().min(1),
    draftRevision: z.uuid().optional(),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    sha: commitShaSchema,
  })
  .refine((c) => c.endLine >= c.startLine);
export type FileCitation = z.infer<typeof fileCitationSchema>;
/** The lines behind a file that a document names, as the agent read them. */
export const documentSourceSchema = z.object({
  /** As the document spells it. */
  file: z.string(),
  citation: fileCitationSchema,
});
export type DocumentSource = z.infer<typeof documentSourceSchema>;
const repositoryTool = z.enum([
  "web_fetch",
  "ask_codebase_analyst",
  "gitlab_read",
  "jira_read",
  "jira_propose",
  "propose_reply",
  "open_request",
  "search_repositories",
  "search_codebase_index",
  "describe_repository",
  // No agent has it any more. Older chats still show that it was used.
  "find_dependents",
  "find_references",
  "propose_repository",
  "work_in_repository",
  "resolve_revision",
  "list_files",
  "read_file",
  "search_files",
  "search_code",
  "read_instructions",
  "read_diff",
  "spawn_agent",
  "message_agent",
  "message_parent",
  "write_document",
  "edit_document",
  "read_document",
  "update_memory",
  "use_skill",
  "read_skill",
  "propose_skill",
  "carry_out",
  "offer_publication",
  "present_plan",
]);
export type RepositoryTool = z.infer<typeof repositoryTool>;

/** Limits shared by the service and its clients. `report` and `brief` count characters. */
export const subagentLimits = { total: 24, name: 48, brief: 8000, report: 12000, messages: 40 };
/** A sub-agent's handle: a few plain words on one line, shown as its chat title. */
export const agentNameSchema = z
  .string()
  .trim()
  .min(2)
  .max(subagentLimits.name)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u);
/** The sub-agent a spawn or a message was for. `ordinal` picks its icon. */
export const agentRefSchema = z.object({
  taskId: z.uuid(),
  name: z.string(),
  ordinal: z.int().nonnegative(),
  model: z.string().optional(),
  effort: z.enum(EFFORTS).optional(),
});
export type AgentRef = z.infer<typeof agentRefSchema>;
/**
 * On a `user.message` or `task.created` payload: another agent wrote the text, not the
 * requester. It never authorizes an edit, a publication or a plugin by itself.
 */
export const agentOriginSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("parent"), taskId: z.uuid() }),
  z.object({
    kind: z.literal("agent"),
    taskId: z.uuid(),
    name: z.string(),
    ordinal: z.int().nonnegative(),
  }),
]);
export type AgentOrigin = z.infer<typeof agentOriginSchema>;
export const agentMessageSchema = z.object({
  text: z.string(),
  from: agentOriginSchema,
  /** A sub-agent's turn ended: its answer, or why there is none. */
  report: z
    .object({ outcome: z.enum(["completed", "failed", "cancelled"]), turn: z.int().positive() })
    .optional(),
  /** A sub-agent passed this on during its turn and needs no answer. Absent: it asked. */
  note: z.literal(true).optional(),
});
export type AgentMessage = z.infer<typeof agentMessageSchema>;

/** What a call that reads or searches was given, as far as it may be shown. */
export const toolDetailSchema = z.object({
  /** Absent for the repository the chat is recorded in. */
  repository: z.string().optional(),
  /** A file or directory. Absent for the root. */
  path: z.string().optional(),
  /** The files the service itself read in one go. */
  paths: z.array(z.string()).optional(),
  query: z.string().optional(),
  startLine: z.int().positive().optional(),
  endLine: z.int().positive().optional(),
});
export type ToolDetail = z.infer<typeof toolDetailSchema>;
/** How much of what a call returned is kept to look at, in characters. */
export const TOOL_OUTPUT = 4000;
const activity = z.object({
  tool: repositoryTool,
  toolCallId: z.string(),
  summary: z.string(),
  detail: toolDetailSchema.optional(),
  /** Set by spawn_agent and message_agent once the sub-agent is known. */
  agent: agentRefSchema.optional(),
  /** Set by write_document and edit_document: the version they saved. A new one is also in the start. */
  document: documentRefSchema.optional(),
  /** Set beside a saved diagram: the files it names that the agent has read. */
  sources: z.array(documentSourceSchema).optional(),
  /** Set by update_memory once it changed something. */
  memory: memoryUpdateSchema.optional(),
  /** Set by propose_skill until 2026-12-26. Its text is a part of the answer now. */
  skillDraft: skillDraftRefSchema.optional(),
});
export const repositoryToolActivitySchema = z.discriminatedUnion("phase", [
  activity.extend({ phase: z.literal("started") }),
  activity.extend({
    phase: z.literal("finished"),
    durationMs: tokens,
    isError: z.boolean(),
    error: z.string().optional(),
    /** The start of the names and places a search or listing found. Never what a file says. */
    output: z.string().optional(),
  }),
]);
export type RepositoryToolActivity = z.infer<typeof repositoryToolActivitySchema>;
export const commandSchema = z.strictObject({
  command: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  cwd: z
    .string()
    .max(480)
    .regex(/^(?:\.|[\w@+-][\w.@+-]*(?:\/[\w@+-][\w.@+-]*)*)$/),
  timeoutSeconds: z.number().int().min(1).max(600),
});
export type ExecutionCommand = z.infer<typeof commandSchema>;
export const setupProgressSchema = z.object({
  phase: z.literal("setup"),
  progress: z
    .object({
      step: z.int().positive(),
      total: z.int().positive(),
      registry: z.enum(["npm", "python", "dotnet"]).optional(),
      timeoutMs: z.int().positive(),
    })
    .refine((p) => p.step <= p.total)
    .optional(), // Older chats saved a single bare setup event.
});
export const copyingSchema = z.object({
  phase: z.literal("copying"),
  setupMs: tokens.optional(),
  restoreMs: tokens.optional(),
});
const testServices = z
  .array(z.enum(["postgres", "redis"]))
  .min(1)
  .max(2)
  .refine((names) => new Set(names).size === names.length);
export function serviceNames(services: z.infer<typeof testServices>): string {
  return services.map((s) => (s === "postgres" ? "PostgreSQL" : "Redis")).join(" and ");
}
export const serviceProgressSchema = z.object({
  phase: z.literal("services"),
  services: testServices,
});
export const setupFailureSchema = z.object({
  reason: z.enum(["metadata", "package", "timeout", "failed", "registry", "service"]),
  services: testServices.optional(),
  dependency: z
    .string()
    .max(128)
    .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/)
    .refine(
      (name) =>
        !/(?:token|secret|password|authkey|api[_-]?key|gh[pousr]_|github_pat_|glpat-|sk-|af_|npm_)/i.test(
          name,
        ),
    )
    .optional(),
});
export type SetupFailure = z.infer<typeof setupFailureSchema>;

/**
 * Explains a setup failure that an older chat recorded. Commands now install what
 * they need in the chat's own workspace, so no new result carries one.
 */
export function setupExplanation(problem?: SetupFailure) {
  switch (problem?.reason) {
    case "service":
      return (
        "Could not start " +
        (problem.services ? serviceNames(problem.services) : "the test services") +
        ". Run the command again."
      );
    case "timeout":
      return "Dependency setup timed out. Run the command again.";
    case "registry":
    case "metadata":
    case "package":
      return (
        "Dependencies" +
        (problem.dependency ? " for " + problem.dependency : "") +
        " could not be installed. Run the command again."
      );
    default:
      return "Dependency setup failed. Run the command again.";
  }
}

export const memoryKillExplanation =
  "The box ran out of memory and stopped a process. The command result is unknown. Use fewer workers, select a single test project or give the box more memory before trying again.";

/** Why a command never started. Each is a fixed word: the box's own message is only logged. */
const boxFailures = [
  "create",
  "prepare",
  "busy",
  "unsupported",
  "interrupted",
  "unreachable",
] as const;
export type BoxFailure = (typeof boxFailures)[number];

/** For the requester and the model. */
export function boxExplanation(problem?: BoxFailure) {
  const reason = {
    create: "A box could not be started, after several tries.",
    prepare: "The box started, but the repository could not be prepared in it.",
    busy: "Every box is in use.",
    unsupported: "The server that took this command cannot run commands.",
    interrupted: "The server stopped while it was preparing the box.",
    unreachable: "The code host did not respond, so repository access could not be checked.",
  };
  return (problem ? reason[problem] + " " : "The box failed. ") + "The command did not run.";
}

export const executionResultSchema = z.object({
  // oomKilled, setupFailure and services are only in results that older chats saved.
  oomKilled: z.literal(true).optional(),
  exitCode: z.number().int().nullable(),
  durationMs: tokens.nullable(),
  setupFailure: setupFailureSchema.optional(),
  services: testServices.optional(),
  stdout: z.string().max(8192),
  stderr: z.string().max(8192),
  truncated: z.boolean(),
  failure: z
    .enum([
      "restore",
      "edit",
      "checkout",
      "setup",
      "start",
      "infrastructure",
      "timeout",
      "uncertain",
      "access",
      "cancelled",
      "expired",
    ])
    .optional(),
  /** Set with an `infrastructure` failure. Older results have none. */
  boxFailure: z.enum(boxFailures).optional(),
  actualSha: commitShaSchema.optional(),
  warm: z.boolean(),
  /** Files the command left changed: how many the draft now holds, and paths it cannot hold. */
  changes: z
    .object({
      saved: z.int().min(0).max(400),
      unsaved: z.array(z.string().max(480)).max(20),
      /** The shell ran, but the workspace could not be captured. */
      incomplete: z.literal(true).optional(),
    })
    .optional(),
  timing: z.object({
    provisionMs: tokens.optional(),
    checkoutMs: tokens.optional(),
    restoreMs: tokens.optional(),
    editMs: tokens.optional(),
    captureMs: tokens.optional(),
    setupMs: tokens.optional(),
    reuseMs: tokens.optional(),
    firstOutputMs: tokens.optional(),
    releaseMs: tokens.optional(),
  }),
});
export type ExecutionResult = z.infer<typeof executionResultSchema>;
export const executionOutputSchema = z.object({
  stream: z.enum(["stdout", "stderr"]),
  text: z.string().min(1).max(4096),
});
export const executionPayloadSchema = z
  .object({
    baseline: z.boolean().optional(),
    draftRevision: z.uuid().optional(),
    digest: z.string().optional(),
    executionId: z.uuid(),
    turn: tokens,
    messageId: z.string(),
    toolCallId: z.string(),
    revision: repositoryRevisionSchema,
  })
  .and(
    z.discriminatedUnion("phase", [
      z.object({
        phase: z.literal("requested"),
        operation: commandSchema,
        headSha: commitShaSchema.optional(),
        /**
         * In a chat with several repositories, the folder of the one that the draft and the commit
         * are of. Empty for a command in the folder that they share.
         */
        folder: z.string().optional(),
        requestedMs: tokens,
      }),
      z.object({ phase: z.literal("provisioning"), queueMs: tokens }),
      z.object({
        phase: z.enum(["queued", "checkout", "reused", "released", "continuing"]),
      }),
      setupProgressSchema,
      copyingSchema,
      serviceProgressSchema,
      z.object({ phase: z.literal("running"), actualSha: commitShaSchema }),
      executionOutputSchema.extend({ phase: z.literal("output") }),
      z.object({
        phase: z.enum(["completed", "failed", "cancelled", "expired"]),
        result: executionResultSchema,
      }),
    ]),
  );
export type ExecutionPayload = z.infer<typeof executionPayloadSchema>;
export const conversationLimits = { steps: 64, afterEdit: 72, edits: 16, commands: 32 } as const;
// Each handoff can reopen history and require up to two summary requests.
// The independent edit decision runs at most once per turn.
const maxClaims = 1 + conversationLimits.edits + conversationLimits.commands;
const conversationTiming = z.object({
  afterExecutionMs: tokens.optional(),
  firstTokenMs: tokens.nullable(),
  firstReadMs: tokens.nullable(),
  firstAnswerMs: tokens.nullable(),
  firstVisibleMs: tokens.nullable().optional(),
  queueMs: tokens.optional(),
  totalMs: tokens.optional(),
  resolutionMs: tokens.optional(),
  analystMs: tokens.optional(),
  modelMs: z
    .array(tokens)
    .max(conversationLimits.afterEdit + 2 + 2 * maxClaims)
    .optional(),
  repository: z
    .object({
      authorizationMs: tokens,
      providerMs: z.array(tokens).max(100),
      cacheHits: tokens,
      cacheMisses: tokens,
      files: tokens,
      bytes: tokens,
      resultBytes: tokens,
      toolCalls: tokens,
      limited: z.boolean(),
    })
    .optional(),
});
export type ConversationTiming = z.infer<typeof conversationTiming>;
const answerId = z.object({ messageId: z.string() });
const author = answerId.extend({ role: z.literal("author") });
const publicLine = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .regex(/^[^\p{C}]+$/u);
const requestText = z.strictObject({
  title: publicLine,
  body: z
    .string()
    .trim()
    .min(1)
    .max(8000)
    .refine((s) => !s.includes("\0") && !/\p{Cs}/u.test(s)),
});
/** Public text the agent drafted when it judged a saved draft ready to
 * publish. The chat offers it as a button bound to that exact revision and
 * content. An offer alone never authorizes publication. */
export const publicationOfferSchema = z.strictObject({
  revision: z.uuid(),
  digest: z.string().min(1),
  message: publicLine,
  /** Used only when publishing opens a new pull or merge request. */
  request: requestText.extend({ body: requestText.shape.body.max(4000) }),
});
export type PublicationOffer = z.infer<typeof publicationOfferSchema>;
export const publicationActionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("prepare"),
    requestId: z.uuid(),
    revision: z.uuid(),
    branch: repositoryRefSchema,
    message: publicLine,
    request: requestText.optional(),
    createRequest: z.literal(true).optional(),
  }),
  z.strictObject({
    action: z.enum(["confirm", "finish"]),
    requestId: z.uuid(),
    id: z.uuid(),
    approval: z.uuid(),
  }),
  z.strictObject({ action: z.enum(["stop", "reconcile"]), requestId: z.uuid(), id: z.uuid() }),
]);
export type PublicationAction = z.infer<typeof publicationActionSchema>;
const publicationPhase = z.enum([
  "preparing",
  "ready",
  "queued",
  "pushing",
  "pushed",
  "creating",
  "finishing",
  "reconciling",
  "uncertain",
  "missing",
  "blocked",
  "stopped",
  "published",
]);
const linkSchema = z.object({
  number: z.number().int().positive(),
  url: z.url({ protocol: /^https?$/ }),
});
export const publicationEventSchema = z.object({
  messageId: z.string().optional(),
  id: z.uuid(),
  actor: z.string(),
  revision: z.uuid(),
  phase: publicationPhase,
  operation: z.enum(["pull-request", "merge-request", "push", "commit"]).optional(),
  branch: repositoryRefSchema,
  target: repositoryRefSchema,
  repository: z.string(),
  commit: commitShaSchema.optional(),
  pushed: z.boolean(),
  link: linkSchema.optional(),
  /** The answer the agent was working on when it pushed. It goes on once the push has ended. */
  answer: z.string().optional(),
});
export type PublicationEvent = z.infer<typeof publicationEventSchema>;
export const publicationEvidenceSchema = z.object({
  account: z.string().min(1),
  repository: z.string().min(1),
  identity: z.string().min(1),
  tree: commitShaSchema,
  commit: commitShaSchema,
  diff: z.string().min(1).max(80000),
  policy: z.string().min(1),
  /** The commands that ran in the chat on exactly this draft. */
  chatChecks: z
    .array(
      commandSchema.pick({ command: true, cwd: true }).extend({
        exitCode: executionResultSchema.shape.exitCode,
        failure: executionResultSchema.shape.failure,
      }),
    )
    .max(32)
    .optional(),
  // Nothing is verified or reviewed before a push any more. Receipts from before still hold these
  // and older clients require them.
  checks: z.array(
    z.object({
      command: z.string(),
      count: z.number().int().nonnegative().optional(),
      baseCount: z.number().int().nonnegative().optional(),
      outcome: z.enum(["passed", "baseline", "regression", "partial", "infrastructure"]),
      base: z.enum(["passed", "failed", "partial", "infrastructure"]),
    }),
  ),
  reviewer: z.string(),
  review: z.enum(["passed", "blocked", "skipped"]),
  findings: z.array(z.string()),
  timing: z.object({ prepare: z.number(), verify: z.number(), review: z.number() }),
});
export type PublicationEvidence = z.infer<typeof publicationEvidenceSchema>;
export const publicationSchema = publicationEventSchema.extend({
  taskId: z.uuid(),
  base: repositoryRevisionSchema,
  digest: z.string(),
  sourceHead: commitShaSchema.nullable(),
  targetHead: commitShaSchema,
  message: z.string(),
  request: requestText.extend({ title: z.string(), body: z.string() }).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  approval: z.uuid().optional(),
  createRequest: z.literal(true).optional(),
  /** The requester asked for this push in the chat, so no preview waits for them. */
  confirmed: z.literal(true).optional(),
  /** The chat was started on this open request, and published nothing itself yet. */
  adopted: z.literal(true).optional(),
  evidence: publicationEvidenceSchema.optional(),
  issue: z.string().optional(),
  attempted: z.boolean(),
});
export type Publication = z.infer<typeof publicationSchema>;
/** As a person sees it. The diff is null where it was not asked for, as in a summary. */
const shownPublicationSchema = publicationSchema.extend({
  evidence: publicationEvidenceSchema
    .extend({ diff: publicationEvidenceSchema.shape.diff.nullable() })
    .optional(),
});
export type ShownPublication = z.infer<typeof shownPublicationSchema>;

export const draftEventSchema = z.object({
  phase: z.enum([
    "requested",
    "restoring",
    "editing",
    "capturing",
    "checkpoint",
    "saving",
    "saved",
    "partial",
    "restored",
    "discarded",
    "stale",
    "conflict",
    "failed",
  ]),
  turn: tokens,
  messageId: z.string(),
  revision: z.uuid().nullable(),
  executionId: z.uuid().optional(),
  toolCallId: z.string().optional(),
  files: z.array(z.object({ path: z.string(), action: z.string() })).optional(),
  headSha: commitShaSchema.nullable().optional(),
  persistenceMs: tokens.optional(),
});
export type DraftEvent = z.infer<typeof draftEventSchema>;

/** Editable composer text. Never offer a slash command or invisible instructions. */
export const promptSuggestionSchema = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^(?!\/)[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u);

/** Narrow only conversation events. Existing box events share these names. */
export const conversationEventSchema = z.discriminatedUnion("type", [
  eventSchema.extend({ type: z.literal("publication"), payload: publicationEventSchema }),
  eventSchema.extend({ type: z.literal("draft"), payload: draftEventSchema }),
  eventSchema.extend({ type: z.literal("execution"), payload: executionPayloadSchema }),
  eventSchema.extend({
    type: z.literal("repo.resolved"),
    payload: answerId.extend({ revision: repositoryRevisionSchema }),
  }),
  // The requester chose another branch between two turns.
  eventSchema.extend({
    type: z.literal("branch.switched"),
    payload: z.object({ repository: z.string(), from: z.string().nullable(), to: z.string() }),
  }),
  eventSchema.extend({
    type: z.literal("agent.tool"),
    payload: author.and(repositoryToolActivitySchema),
  }),
  // The whole checklist of the turn, as it stands from here on.
  eventSchema.extend({ type: z.literal("agent.checklist"), payload: author.and(checklistSchema) }),
  eventSchema.extend({
    type: z.literal("agent.message"),
    // A note is a whole sentence written before a group of tool calls. It stays beside
    // that work. Any other text is a piece of the answer as it streams.
    payload: author.extend({ text: z.string(), note: z.literal(true).optional() }),
  }),
  eventSchema.extend({
    type: z.literal("task.completed"),
    payload: answerId.extend({
      turn: tokens,
      summary: z.string(),
      promptSuggestion: promptSuggestionSchema.optional(),
      workIn: discoveryRepositorySchema.optional(),
      continueRequest: z.string().min(1).max(20000).optional(),
      /** The request needs a working repository and the agent could not settle on one. */
      chooseRepository: z.literal(true).optional(),
      /** The request needs an account that the requester has not connected. */
      connect: z.literal("gitlab").optional(),
      usage: z.object({ inputTokens: tokens, outputTokens: tokens, cachedInputTokens: tokens }),
      revision: repositoryRevisionSchema.optional(),
      citations: z.array(fileCitationSchema).optional(),
      timing: conversationTiming.optional(),
      publicationOffer: publicationOfferSchema.optional(),
      /** What a turn in plan mode proposes to do. It waits for the requester to approve it. */
      plan: planSchema.optional(),
      /** The answer ends with something the agent can do once the requester says so. */
      proposalOffer: proposalOfferSchema.optional(),
      /** The same before 2026-12-26, when the answer did not hold the text. */
      pluginActionIds: z.array(z.uuid()).optional(),
    }),
  }),
]);

const taskSource = z.enum(TASK_SOURCES);
export const taskSchema = z.object({
  /** Latest activity for list rows, only when requested. */
  activity: z.array(eventSchema).optional(),
  id: z.string(),
  workflow: z.literal("conversation").optional(),
  /** The project it belongs to now. */
  projectId: z.uuid().optional(),
  /** What it was launched with, when that was a project's own repositories. */
  environment: workspaceEnvironmentSchema.optional(),
  /** When its requester archived it. Archived tasks are left out of the lists. */
  archivedAt: z.iso.datetime().optional(),
  /** Present on a sub-agent: the chat that started it, its name there and its icon. */
  agent: z
    .object({ parentId: z.uuid(), name: z.string(), ordinal: z.int().nonnegative() })
    .optional(),
  reviewOnly: z.object({ project: z.number(), iid: z.number() }).optional(),
  model: z.string().optional(),
  effort: z.enum(EFFORTS).optional(),
  /** Where it was started. Absent when unrecorded. */
  startSource: taskSource.optional(),
  title: z.string(),
  prompt: z.string(),
  status: z.enum(TASK_STATUSES),
  phase: z.enum(TASK_PHASES),
  tla: z.string().nullable(),
  repo: z.string().nullable(),
  repoSlug: z.string().nullable(),
  /** Browser link when available. Older servers omit it. */
  repoUrl: z.string().url().nullable().optional(),
  result: taskResultSchema.nullable(),
  error: z.string().nullable(),
  /** Turns of the conversation so far: 1 for the original request, +1 per follow-up. */
  turns: z.number(),
  /** The chat stopped with a plan that waits for its requester to decide. */
  planReady: z.literal(true).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type TaskDto = z.infer<typeof taskSchema>;

const taskModelsSchema = z.object({
  /** Listed from lightest to strongest. */
  available: z.array(z.string()),
  default: z.string(),
  /** The deployment's thinking effort, used when a task names none. */
  effort: z.enum(EFFORTS).optional(),
});

export const taskDetailSchema = taskSchema.extend({
  /** Historical background tasks have no executor for follow-up turns. */
  historyOnly: z.literal(true).optional(),
  sideChatAvailable: z.literal(true).optional(),
  /** The host whose pull or merge requests can be listed for the task's repository. */
  requestsProvider: z.enum(["github", "gitlab"]).optional(),
  setupEnvironment: z.boolean().optional(),
  /** For the requester: the suggestion this chat was started from. */
  suggestion: chatSuggestionSchema.optional(),
  /** On a sub-agent, for its requester: the chat it reports to. */
  parent: z.object({ id: z.uuid(), title: z.string() }).optional(),
  /** For the requester: the sub-agents this chat started, oldest first, archived ones included. */
  agents: z
    .array(
      agentRefSchema.extend({
        title: z.string(),
        status: z.enum(TASK_STATUSES),
        archived: z.literal(true).optional(),
      }),
    )
    .optional(),
  chat: z
    .object({
      /** Present when this chat accepts model changes on follow-up turns. */
      models: taskModelsSchema.optional(),
      intent: chatIntentSchema.optional(),
      autoSelectAvailable: z.literal(true).optional(),
      /** Plan mode is on: the agent changes nothing until a plan is approved. */
      planning: z.literal(true).optional(),
      repositories: z
        .array(chatRepositorySchema.extend({ slug: z.string(), sha: commitShaSchema.optional() }))
        .optional(),
      /** One for each of `repositories`, in their order. */
      branches: z
        .array(
          z.object({
            /** Null until the code host has said what the default branch is. */
            name: z.string().nullable(),
            /** The chat changed something there, so it stays on this branch. */
            fixed: z.literal(true).optional(),
          }),
        )
        .optional(),
      scopeVersion: z.int().nonnegative().optional(),
      ref: z.string().optional(),
      execute: z.boolean(),
      /** Commands run beside the service itself, not in a container of their own. */
      unisolatedCommands: z.literal(true).optional(),
      edit: z.boolean(),
      images: z.boolean(),
      imageModels: z.array(z.string()).optional(),
    })
    .optional(),
  /** The turn is stopping. Omitted when no cancellation is pending. */
  cancelling: z.boolean().optional(),
});
export type TaskDetailDto = z.infer<typeof taskDetailSchema>;

/** Subscribe before reading a snapshot. A sync after a gap calls for a fresh snapshot. */
export const taskUpdateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sync") }),
  z.object({ kind: z.literal("upsert"), task: taskDetailSchema }),
  z.object({ kind: z.literal("deleted"), id: z.string() }),
  z.object({ kind: z.literal("activity"), id: z.string(), activity: z.array(eventSchema) }),
]);
export type TaskUpdate = z.infer<typeof taskUpdateSchema>;

export const tokenUsageQuery = z.strictObject({
  timeZone: z
    .string()
    .max(80)
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: zone });
        return !/^[+-]/.test(zone);
      } catch {
        return false;
      }
    }),
});
export const tokenUsageSchema = z.array(z.object({ day: z.iso.date(), tokens }));
export type TokenUsage = z.infer<typeof tokenUsageSchema>;

export const listTasksQuerySchema = z.object({
  includeActivity: z.literal("true").optional(),
  includeActive: z.literal("true").optional(),
  status: z.string().optional(),
  /** Only archived tasks. Without it they are left out. */
  archived: z.literal("true").optional(),
  /**
   * Text in the title, the first message, the repository's name or the ID. The Mac app looks for
   * chats this way. `/chat-search` also finds what was said in them.
   */
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().optional(),
  cursor: z.string().max(100).optional(),
});

export const listTasksResponseSchema = z.object({
  tasks: z.array(taskSchema),
  nextCursor: z.string().nullable().optional(),
  /** Extra active work beyond a full, unfiltered first page. */
  olderActive: z.array(taskSchema).optional(),
  /**
   * The sub-agents of the chats on this page. They are left out of `tasks` and never
   * count toward `limit`, so a sub-agent arrives with its parent. The archive and the results
   * of a search are flat.
   */
  agents: z.array(taskSchema).optional(),
});
export type ListTasksResponse = z.infer<typeof listTasksResponseSchema>;

export const searchChatsQuerySchema = z.object({
  search: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const chatMatchSchema = z.object({
  /** The event that holds the message. 0 is the message that started the chat. */
  seq: z.number().int().nonnegative(),
  /** The text as the message has it, with a little of what stands around it. */
  before: z.string(),
  text: z.string(),
  after: z.string(),
});
export type ChatMatch = z.infer<typeof chatMatchSchema>;
export const searchChatsResponseSchema = z.object({
  /** Titles first, then messages, then repositories and IDs. Archived chats and sub-agents too. */
  results: z.array(
    z.object({
      chat: taskSchema,
      /** The newest message with the text. Absent where the title has it. */
      match: chatMatchSchema.optional(),
    }),
  ),
});
export type SearchChatsResponse = z.infer<typeof searchChatsResponseSchema>;

/** A document with the chat it was written in, as the list across a person's chats has it. */
export const artifactSchema = documentSchema
  .pick({ id: true, name: true, title: true, version: true, createdAt: true, updatedAt: true })
  .extend({
    chat: taskSchema
      .pick({ id: true, title: true, agent: true })
      /** An archived chat cannot be opened. What it wrote still can. */
      .extend({ archived: z.boolean() }),
  });
export type Artifact = z.infer<typeof artifactSchema>;
export const listArtifactsQuerySchema = z.object({
  kind: z.enum(DOCUMENT_KINDS).optional(),
  /** Text in the title, the file name or the title of the chat. */
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().max(100).optional(),
});
export const listArtifactsResponseSchema = z.object({
  /** The one written last comes first. */
  artifacts: z.array(artifactSchema),
  nextCursor: z.string().nullable(),
});
export type ListArtifactsResponse = z.infer<typeof listArtifactsResponseSchema>;

export const archiveTaskRequestSchema = z.strictObject({ archived: z.boolean() });

/** Longer than any title the factory gives a task itself. */
export const TASK_TITLE_LIMIT = 200;
export const renameTaskRequestSchema = z.strictObject({
  title: z
    .string()
    .transform((title) => title.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1, "Give a title.").max(TASK_TITLE_LIMIT)),
});

/** A model or effort applies from when the agent reads the message, also in the middle of a turn. */
const messageTurnSchema = chatTurnSchema.safeExtend({
  /** Prepare this exact revision. Only an explicit creation action may also push. */
  createRequest: z.literal(true).optional(),
  publicationRevision: z.uuid().optional(),
  /**
   * Approves the plan that this event holds, and turns plan mode off. Refused unless it is the
   * latest one and the chat still waits for a decision on it.
   */
  approvesPlan: z.int().positive().optional(),
  model: createTaskRequestSchema.shape.model,
  effort: createTaskRequestSchema.shape.effort,
});
export type MessageTurn = z.infer<typeof messageTurnSchema>;
/** What a message changes about the model, as its event records it. */
export const messageChoiceSchema = z.object({
  model: messageTurnSchema.shape.model,
  effort: messageTurnSchema.shape.effort,
});

const messageText = z.string().trim().min(1).max(20_000);
export const sendMessageRequestSchema = z
  .object({
    /** Confirm a specific side turn. Its ID doubles as the message retry key. */
    sideChatId: z.uuid().optional(),
    queue: z.boolean().optional(),
    scopeVersion: z.int().nonnegative().optional(),
    turn: messageTurnSchema.optional(),
    requestId: z.uuid().optional(),
    /** Empty only when files say it all. */
    text: z.string().trim().max(20_000),
  })
  .refine((m) => m.text || m.turn?.attachment, "Write a message or attach a file.");
export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>;

export const sideChatQuerySchema = z.strictObject({ chatId: z.uuid().optional() });
export const sideQuestionSchema = z.strictObject({
  chatId: z.uuid(),
  id: z.uuid(),
  after: z.int().nonnegative(),
  question: messageText,
  /** Overrides apply only to this side chat. */
  model: createTaskRequestSchema.shape.model,
  effort: createTaskRequestSchema.shape.effort,
});
export type SideQuestion = z.infer<typeof sideQuestionSchema>;

export const sideTurnSchema = z.object({
  id: z.uuid(),
  question: z.string(),
  /** Earlier exchanges predate per-chat model selection. */
  model: z.string().nullish(),
  effort: z.enum(EFFORTS).nullish(),
  /** A request is the exact, unsent text to review in the confirmation. */
  kind: z.enum(["answer", "request"]),
  text: z.string(),
  sent: z.boolean(),
});
export type SideTurn = z.infer<typeof sideTurnSchema>;

export const sideChatHistorySchema = z.object({
  models: taskModelsSchema.optional(),
  mainModel: z.string().optional(),
  chats: z.array(z.object({ id: z.uuid(), title: z.string() })),
  turns: z.array(sideTurnSchema),
});
export type SideChatHistory = z.infer<typeof sideChatHistorySchema>;

export const queuedMessageActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ seq: z.int().positive(), action: z.enum(["steer", "remove"]) }),
  z.strictObject({
    seq: z.int().positive(),
    action: z.literal("edit"),
    text: messageText,
  }),
]);
export type QueuedMessageAction = z.infer<typeof queuedMessageActionSchema>;

export const eventsQuerySchema = z.object({
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export const eventsResponseSchema = z.object({ events: z.array(eventSchema) });
export type EventsResponse = z.infer<typeof eventsResponseSchema>;

/** One file of a task's change. */
export const fileDiffSchema = z.object({
  path: z.string(),
  /** Where a renamed file was before. */
  oldPath: z.string().nullable(),
  status: z.enum(["added", "modified", "deleted", "renamed"]),
  binary: z.boolean(),
  additions: z.number(),
  deletions: z.number(),
  /** The hunks, as git writes them: empty when no line changed, null when too long to send. */
  diff: z.string().nullable(),
});
export type FileDiff = z.infer<typeof fileDiffSchema>;

export const draftActionSchema = z.strictObject({
  requestId: z.uuid(),
  expectedRevision: z.uuid().nullable(),
  expectedPartial: z.uuid().nullable(),
  action: z.enum(["restore", "undo", "discard", "resume", "drop"]),
  target: z.uuid().optional(),
});
export type DraftAction = z.infer<typeof draftActionSchema>;
const draftRevisionSchema = z.object({
  id: z.uuid(),
  historical: z.boolean().optional(),
  parent: z.uuid().nullable(),
  turn: tokens,
  createdAt: z.string(),
  completedAt: z.string().nullable(),
  digest: z.string(),
  action: z.string(),
});
export type DraftRevision = z.infer<typeof draftRevisionSchema>;
export const draftSchema = z.object({
  editable: z.boolean().optional(),
  publishable: z.boolean().optional(),
  /** The person cannot push to its repository, so the changes stay in the chat. */
  readOnly: z.literal(true).optional(),
  publication: shownPublicationSchema.optional(),
  published: shownPublicationSchema.optional(),
  id: z.string(),
  base: repositoryRevisionSchema,
  headSha: commitShaSchema.nullable(),
  current: draftRevisionSchema.nullable(),
  history: z.array(draftRevisionSchema),
  // Net edits including pushed revisions and unfinished checkpoints. TaskChanges.files stays publishable.
  allChanges: z.array(fileDiffSchema).optional(),
  latest: z.array(fileDiffSchema),
  partial: z.object({ revision: draftRevisionSchema, files: z.array(fileDiffSchema) }).nullable(),
  checks: z.array(
    z.object({
      baseline: z.boolean().optional(),
      id: z.uuid(),
      turn: tokens,
      sha: commitShaSchema,
      revision: z.uuid().nullable(),
      digest: z.string().nullable(),
      current: z.boolean(),
      operation: commandSchema,
      result: executionResultSchema,
    }),
  ),
});
export type Draft = z.infer<typeof draftSchema>;
/**
 * What keeps a draft from being pushed. It stays on the commit it was made on, and a first push
 * starts a branch from there, so newer commits on the branch the chat began on do not matter.
 * They do on the branch the chat pushes to itself, where the next commit follows its last one.
 */
export function branchIssue({ base, headSha, published }: Draft): "gone" | "moved" | undefined {
  if (!headSha) return "gone";
  return headSha !== base.sha && published?.branch === base.ref ? "moved" : undefined;
}

/** What a task has changed so far, as last saved. */
export const citedFileQuerySchema = z.strictObject({
  seq: z.coerce.number().int().positive(),
  index: z.coerce.number().int().nonnegative(),
});
export const citedFileSchema = z.object({ lines: z.array(z.string()) });
export type CitedFile = z.infer<typeof citedFileSchema>;

export const taskChangesSchema = z.object({
  /** The branch and commit the change is against. Null before work has started. */
  baseBranch: z.string().nullable(),
  baseSha: z.string().nullable(),
  /** The branch the work is on, once there is one. */
  branch: z.string().nullable(),
  draft: draftSchema.optional(),
  files: z.array(fileDiffSchema),
  /** All that the chat has, the one it is recorded in first. Absent for a chat with one. */
  repositories: z
    .array(
      chatRepositorySchema.extend({
        slug: z.string(),
        /** The one that is meant where a request names none: where it published last, or its first. */
        working: z.boolean(),
        files: tokens,
        additions: tokens,
        deletions: tokens,
      }),
    )
    .optional(),
});
/** Which of a chat's repositories to read or act on. Absent: the one it is recorded in. */
export const taskRepositoryQuerySchema = chatRepositorySchema
  .partial()
  .refine(
    ({ tla, repo }) => (tla === undefined) === (repo === undefined),
    "Supply both tla and repo.",
  );
export type ChatRepository = z.infer<typeof chatRepositorySchema>;
export type TaskChanges = z.infer<typeof taskChangesSchema>;
/**
 * With `summary`, a chat's changes come as last saved, without asking the code host for
 * anything: every `diff` is null and `headSha` is the commit the draft is based on.
 */
export const taskChangesQuerySchema = z.intersection(
  taskRepositoryQuerySchema,
  z.object({ summary: z.literal("true").optional() }),
);

export const meResponseSchema = z.object({
  user: z.object({
    id: z.string(),
    email: z.string(),
    displayName: z.string(),
    isAdmin: z.boolean(),
  }),
  /** Omitted on deployments without Codebase Analyst. */
  analyst: z
    .object({
      connected: z.boolean(),
      /** Present for Okta popup sign-in using the existing root SPA registration. */
      rootRedirectUri: z.string().url().optional(),
    })
    .optional(),
  reviewsAvailable: z.boolean().optional(),
  jiraDemo: z.boolean().optional(),
  gitlabAvailable: z.boolean().optional(),
  /** Where the web app records which features are used. Omitted where it records nothing. */
  fullstoryOrgId: z.string().optional(),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

export const repoSearchSchema = z.object({
  search: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Filter by project name or namespace."),
  scope: z
    .enum(["member", "all"])
    .optional()
    .describe(
      "Defaults to GitLab memberships. Use all to include other visible projects, including public ones.",
    ),
  cursor: z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .refine((s) => Number.isSafeInteger(Number(s)))
    .optional()
    .describe("Pass nextCursor with the same search and scope for the next GitLab page."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(99)
    .optional()
    .describe("GitLab projects per page, default 50."),
});
export const catalogQuerySchema = repoSearchSchema.extend({
  discover: z.literal("gitlab").optional(),
  limit: z.coerce.number().int().min(1).max(99).optional(),
});
export type CatalogQuery = z.infer<typeof catalogQuerySchema>;

export const catalogResponseSchema = z.object({
  conversationsAvailable: z.boolean().optional(),
  /** Read only by web pages opened before 2026-12-25. */
  chatModes: z.boolean().optional(),
  chatWorkspace: z.boolean().optional(),
  /** How many sub-agents one chat can have working at once. Absent: chats cannot start any. */
  subagents: z.int().positive().optional(),
  autoSelectAvailable: z.literal(true).optional(),
  workspaceEnvironments: z.boolean().optional(),
  /** `/repository-branches` is there, and a chat can name the branch of each repository. */
  branches: z.literal(true).optional(),
  /** `/projects` is there, and a new chat may name a project. */
  projects: z.boolean().optional(),
  /** The open requests of a project's repositories are watched for what they need. */
  projectSuggestions: z.literal(true).optional(),
  chatGitLabDiscovery: z.boolean().optional(),
  imageModels: z.array(z.string()).optional(),
  executionAvailable: z.boolean().optional(),
  /** Chat commands run beside the service itself, not in a container of their own. */
  unisolatedCommands: z.literal(true).optional(),
  /** A chat can open any GitLab project its person can read. Without push access its changes stay in the chat. */
  readOnlyChats: z.literal(true).optional(),
  publicationAvailable: z.boolean().optional(),
  editingAvailable: z.boolean().optional(),
  githubAvailable: z.boolean().optional(),
  taskModels: taskModelsSchema.optional(),
  /** The chat box can take dictation: PCM16 mono audio at this rate. See transcriptionEventSchema. */
  transcription: z.object({ sampleRate: z.int().positive() }).optional(),
  /** Opt-in discovery omits GitLab credentials, account metadata and diagnostics. */
  gitlab: z
    .array(
      z.object({
        slug: z.string(),
        repo: z.string().optional(),
        blocked: z.string().optional(),
      }),
    )
    .optional(),
  nextCursor: z.string().nullable().optional(),
  warning: z.string().optional(),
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
          readOnly: z.boolean().optional(),
          scmProvider: z.string().optional(),
          /** Absent when only the code host knows. */
          defaultBranch: z.string().optional(),
          repoUrl: z.string().url().nullable().optional(),
        }),
      ),
    }),
  ),
});
export type CatalogResponse = z.infer<typeof catalogResponseSchema>;

/**
 * Dictation is a WebSocket. The client sends audio as binary frames, and these commands as text.
 * The server answers with `transcriptionEventSchema`, then closes.
 */
export const transcriptionCommandSchema = z.discriminatedUnion("type", [
  /**
   * The chat's repositories, so that a spoken file name becomes a mention of the file.
   * `prefix` goes before each path, as it does for a chat's second repository.
   */
  z.strictObject({
    type: z.literal("files"),
    sources: z
      .array(z.strictObject({ query: repositoryFilesQuerySchema, prefix: z.string().max(300) }))
      .max(5),
  }),
  /** The person is done. The final text follows. */
  z.strictObject({ type: z.literal("stop") }),
]);
export type TranscriptionCommand = z.infer<typeof transcriptionCommandSchema>;
export type DictationFiles = Extract<TranscriptionCommand, { type: "files" }>["sources"];

export const transcriptionEventSchema = z.discriminatedUnion("type", [
  /** Everything dictated so far. It replaces the last one, since earlier words can change. */
  z.object({ type: z.literal("text"), text: z.string() }),
  /**
   * The final text. With `cut`, some of what was said may be missing: the dictation reached its
   * longest (`limit`), or its last words were not transcribed in time (`late`).
   */
  z.object({
    type: z.literal("done"),
    text: z.string(),
    cut: z.enum(["limit", "late"]).optional(),
  }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);
export type TranscriptionEvent = z.infer<typeof transcriptionEventSchema>;
/**
 * Browsers cannot set headers on a WebSocket, so the API token travels as a second subprotocol.
 * The server only ever answers with the first.
 */
export const TRANSCRIPTION_PROTOCOL = "af.transcription.v1";
export const TOKEN_PROTOCOL = "af.token.";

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

export const githubStatusSchema = z.object({
  login: z.string(),
  projects: z.array(
    z.object({
      slug: z.string(),
      description: z.string(),
      defaultBranch: z.string(),
      archived: z.boolean(),
      canPush: z.boolean(),
    }),
  ),
});
export type GitHubStatusResponse = z.infer<typeof githubStatusSchema>;
export const githubRepoRequestSchema = z.object({
  slug: z
    .string()
    .max(256)
    .regex(/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/)
    .refine((slug) => !/\/\.{1,2}$/.test(slug)),
});
export const githubRepoResponseSchema = z.object({ tla: z.string(), repo: z.string() });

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
  /** Nothing is wrong: this person can connect their account under Settings → Plugins. */
  connectable: z.literal(true).optional(),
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

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

/** Signing in with a GitLab access token: see AF_GITLAB_SIGNIN. */
export const gitlabLoginRequestSchema = z.object({
  token: z.string().trim().min(8).max(500),
});
export const gitlabLoginResponseSchema = z.object({
  /** The Agent Factory API token. Shown once. */
  token: z.string(),
  user: z.object({ id: z.string(), email: z.string(), displayName: z.string() }),
  /** The GitLab username the token belongs to. */
  login: z.string(),
});
export type GitLabLoginResponse = z.infer<typeof gitlabLoginResponseSchema>;

/** What GitLab sent the browser back with, and the PKCE verifier the browser kept. */
export const gitlabOAuthLoginRequestSchema = z.object({
  code: z.string().min(1).max(2000),
  codeVerifier: z.string().min(43).max(128),
  redirectUri: z.string().url().max(2000),
});
export type GitLabOAuthLoginRequest = z.infer<typeof gitlabOAuthLoginRequestSchema>;

/** Connecting GitLab as a plugin, with what a sign-in there gave: see AF_GITLAB_PLUGIN. */
export const connectGitLabRequestSchema = gitlabOAuthLoginRequestSchema;
export type ConnectGitLabRequest = z.infer<typeof connectGitLabRequestSchema>;

/** Signing in with a company identity provider (OpenID Connect): see AF_OIDC_ISSUER. */
export const oidcConfigSchema = z.object({
  authorizationEndpoint: z.string(),
  clientId: z.string(),
  scope: z.string(),
  /**
   * The redirect URI registered for the site this app is served under: see
   * AF_OIDC_REDIRECT_URI. Absent: the app's own address.
   */
  redirectUri: z.string().optional(),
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

export const okResponseSchema = z.object({ ok: z.literal(true) });

export const errorResponseSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

/**
 * The paths under `/v1`. What each takes, answers and refuses is in `docs/workspace-api.md`,
 * and `test/docs.test.ts` fails when a path is missing there.
 */
export const ROUTES = {
  jira: "/jira",
  plugins: "/plugins",
  plugin: (id: PluginId) => `/plugins/${encodeURIComponent(id)}`,
  connectPlugin: (id: PluginId) => `/plugins/${encodeURIComponent(id)}/connect`,
  pluginCallback: (id: PluginId) => `/plugins/${encodeURIComponent(id)}/callback`,
  pluginActions: (id: string) => `/tasks/${encodeURIComponent(id)}/plugin-actions`,
  skillDrafts: (id: string) => `/tasks/${encodeURIComponent(id)}/skill-drafts`,
  me: "/me",
  analyst: "/me/codebase-analyst",
  tokenUsage: "/me/token-usage",
  memories: "/me/memories",
  askMemory: "/me/memories/ask",
  memorySettings: "/me/memories/settings",
  skills: "/me/skills",
  skill: (id: string) => `/me/skills/${encodeURIComponent(id)}`,
  catalog: "/catalog",
  repositoryFiles: "/repository-files",
  repositoryBranches: "/repository-branches",
  reviews: "/reviews",
  reviewLink: "/reviews/open",
  reviewDetail: "/reviews/detail",
  reviewDiff: "/reviews/diff",
  reviewDiscussions: "/reviews/discussions",
  discussionAction: "/reviews/discussions/action",
  reviewAsk: "/reviews/ask",
  reviewFix: "/reviews/fix",
  reviewTrace: "/reviews/trace",
  conversations: "/conversations",
  chatUploads: "/chat-uploads",
  transcription: "/transcription",
  chatUpload: (id: string) => `/chat-uploads/${encodeURIComponent(id)}`,
  projects: "/projects",
  project: (id: string) => `/projects/${encodeURIComponent(id)}`,
  projectSuggestions: (id: string) => `/projects/${encodeURIComponent(id)}/suggestions`,
  projectSuggestion: (id: string, suggestion: string) =>
    `/projects/${encodeURIComponent(id)}/suggestions/${encodeURIComponent(suggestion)}`,
  startSuggestion: (id: string, suggestion: string) =>
    `/projects/${encodeURIComponent(id)}/suggestions/${encodeURIComponent(suggestion)}/chat`,
  chatRepositories: (id: string) => `/conversations/${encodeURIComponent(id)}/repositories`,
  chatRequests: "/chat-requests",
  chatSearch: "/chat-search",
  tasks: "/tasks",
  taskUpdates: "/tasks/stream",
  task: (id: string) => `/tasks/${encodeURIComponent(id)}`,
  events: (id: string) => `/tasks/${encodeURIComponent(id)}/events`,
  publication: (id: string) => `/tasks/${encodeURIComponent(id)}/publication`,
  draft: (id: string) => `/tasks/${encodeURIComponent(id)}/draft`,
  source: (id: string) => `/tasks/${encodeURIComponent(id)}/source`,
  changes: (id: string) => `/tasks/${encodeURIComponent(id)}/changes`,
  requests: (id: string) => `/tasks/${encodeURIComponent(id)}/requests`,
  request: (id: string, number: number) => `/tasks/${encodeURIComponent(id)}/requests/${number}`,
  eventStream: (id: string) => `/tasks/${encodeURIComponent(id)}/events/stream`,
  queuedMessage: (id: string) => `/tasks/${encodeURIComponent(id)}/messages/queue`,
  sideChats: (id: string) => `/tasks/${encodeURIComponent(id)}/side-chats`,
  messages: (id: string) => `/tasks/${encodeURIComponent(id)}/messages`,
  messageFiles: (id: string, seq: number) =>
    `/tasks/${encodeURIComponent(id)}/messages/${seq}/files`,
  documents: (id: string) => `/tasks/${encodeURIComponent(id)}/documents`,
  document: (id: string, documentId: string) =>
    `/tasks/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}`,
  artifacts: "/artifacts",
  artifact: (id: string) => `/artifacts/${encodeURIComponent(id)}`,
  share: (id: string) => `/tasks/${encodeURIComponent(id)}/share`,
  feedback: (id: string) => `/tasks/${encodeURIComponent(id)}/feedback`,
  sharedChat: (token: string) => `/shared-chats/${encodeURIComponent(token)}`,
  cancel: (id: string) => `/tasks/${encodeURIComponent(id)}/cancel`,
  archive: (id: string) => `/tasks/${encodeURIComponent(id)}/archive`,
  title: (id: string) => `/tasks/${encodeURIComponent(id)}/title`,
  authGitlab: "/auth/gitlab",
  authGitlabOAuth: "/auth/gitlab/oauth",
  authOidc: "/auth/oidc",
  authLogout: "/auth/logout",
  gitlab: "/gitlab",
  github: "/github",
  githubRepos: "/github/repos",
  gitlabRepos: "/gitlab/repos",
} as const;

export const JIRA_STATUSES = [
  "New",
  "Refinement ready",
  "In refinement",
  "Ready",
  "In progress",
  "In review",
  "In validation",
  "Done",
] as const;
export const JIRA_KINDS = ["Story", "Task", "Bug"] as const;
export const JIRA_PRIORITIES = ["High", "Medium", "Low"] as const;
export const JIRA_BOT = "@Codi-Integration";
const jiraFields = z.strictObject({
  label: z.string().trim().max(32),
  summary: z.string().trim().min(1).max(240),
  description: z.string().trim().max(12000),
  status: z.enum(JIRA_STATUSES),
  kind: z.enum(JIRA_KINDS),
  priority: z.enum(JIRA_PRIORITIES),
  assignee: z.uuid().nullable(),
});
const issueId = z.int().positive();
const target = { id: issueId, revision: z.int().positive() };
export const jiraChangeSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), fields: jiraFields }),
  z.strictObject({
    action: z.literal("update"),
    ...target,
    fields: jiraFields.partial(),
    before: issueId.optional(),
  }),
  z.strictObject({
    action: z.literal("comment"),
    ...target,
    body: z.string().trim().min(1).max(4000),
    nonce: z.uuid(),
  }),
]);
export const jiraResultSchema = z.object({ id: issueId });
export const jiraIssueSchema = jiraFields.extend({ ...target, reporter: z.uuid().nullable() });
export const jiraBoardSchema = z.object({
  people: z.array(z.object({ id: z.uuid(), name: z.string(), sample: z.boolean() })),
  issues: z.array(jiraIssueSchema),
  comments: z.array(
    z.object({
      id: z.uuid(),
      issueId,
      body: z.string(),
      author: z.uuid().nullable(),
      bot: z.boolean(),
      createdAt: z.string(),
      task: z
        .object({ id: z.uuid(), status: z.enum(TASK_STATUSES), mr: z.string().nullable() })
        .nullable(),
    }),
  ),
});
export type JiraChange = z.infer<typeof jiraChangeSchema>;
export type JiraFields = z.infer<typeof jiraFields>;
export type JiraBoard = z.infer<typeof jiraBoardSchema>;
export type JiraIssue = z.infer<typeof jiraIssueSchema>;

export const jiraCommand =
  /^@Codi-Integration\b[:,]?\s+(?:please\s+)?(?:implement|start|kick off|build|fix|run)\b/i;

export * from "./review-contract";
export * from "./request-contract";
