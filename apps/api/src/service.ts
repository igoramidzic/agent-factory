/** How this service was set up, and what follows from it for its routes. */

import {
  chatImageModels,
  type AuthProvider,
  type CatalogResponse,
  type ChatCapabilities,
  type DirectoryStore,
  type DiscoverRepositories,
  type JiraDemoStore,
  type LanguageModel,
  type Repo,
  type Task,
  type TaskStore,
} from "@af/core";
import type { PgStore } from "@af/db";
import type { FastifyRequest } from "fastify";
import type { AdminApp } from "./admin-app";
import type { createAnalyst } from "./analyst";
import { HttpError } from "./errors";
import type { createGitHubConnect } from "./github";
import type { GitLabConnect } from "./gitlab";
import type { GitLabAccounts } from "./gitlab-accounts";
import { idParams, userOf } from "./http";
import type { OidcSignIn } from "./oidc-signin";
import type { JiraPlugin } from "./plugins";
import type { ConversationRepositories } from "./repositories";
import type { RequestHosts } from "./request-hosts";
import type { TaskRequests } from "./requests";
import type { Reviews } from "./reviews";
import type { SideChats } from "./side-chats";
import type { Transcription } from "./transcription";
import type { WebApp } from "./web";

export interface AppOptions {
  jiraDemo?: JiraDemoStore;
  fullstoryOrgId?: string;
  plugins?: {
    jira: JiraPlugin | undefined;
    /** Absent: GitLab signs people in, everyone shares the factory's token, or it is off. */
    gitlab?: Pick<GitLabAccounts, "status" | "connect" | "disconnect"> | undefined;
  };
  jiraPersonalGitLab?: (user: string) => Promise<boolean>;
  store: TaskStore &
    DirectoryStore &
    Pick<
      PgStore,
      | "workingDraft"
      | "draftRepository"
      | "pluginActions"
      | "listAgents"
      | "listAgentsOf"
      | "documents"
      | "shares"
      | "feedback"
      | "memories"
      | "changeMemories"
      | "suggestions"
      | "skills"
      | "saveSkill"
      | "skillDrafts"
    >;
  auth: AuthProvider;
  sideChats?: SideChats;
  /** Carries out what someone tells their memory on the settings page. Absent: that route answers 404. */
  memoryModel?: () => LanguageModel;
  /** What chats can do here. Absent: they only read. */
  chat?: ChatCapabilities;
  submitPublication?: PgStore["submitPublication"];
  privateRepositories?: ConversationRepositories;
  discovery?: DiscoverRepositories;
  citedDraft?: PgStore["citedDraft"];
  storeDraft?: PgStore["taskDraft"];
  taskModels?: CatalogResponse["taskModels"];
  ticketPattern?: string;
  titleModel?: (tlaId: string | null, chatModel?: string) => Promise<LanguageModel>;
  /** Tasks one person may have queued or running at once. Admins are exempt. */
  maxActiveTasks?: number;
  /** Sub-agents one chat may have working at once. Absent: chats start none. */
  subagents?: number;
  gitlabEnabled?: boolean;
  github?: ReturnType<typeof createGitHubConnect>;
  /** The configured project directory. Absent: the GitLab routes answer 404. */
  gitlab?: GitLabConnect;
  reviews?: Reviews;
  /** Lists a repository's pull or merge requests. Absent: the route answers 404. */
  requests?: TaskRequests;
  /** Reads people's own open requests, for the suggestions about them. */
  requestHosts?: RequestHosts;
  /** Something watches those requests. Absent: projects suggest nothing. */
  suggestions?: { wake: () => void };
  /** Instance used for project links, independent of the viewer's connection. */
  gitlabUrl?: string;
  /** Signing in with GitLab: see AF_GITLAB_SIGNIN. */
  gitlabSignIn?: GitLabAccounts;
  /** Sign-in with a company identity provider: see AF_OIDC_ISSUER. */
  oidcSignIn?: OidcSignIn;
  analyst?: ReturnType<typeof createAnalyst>;
  /** Live speech to text. Absent: the chat box has no microphone. */
  transcription?: Transcription;
  /** The built web app, served on this port for everything that is not the API. */
  web?: WebApp;
  /** The admin app, under a path of its own. */
  admin?: AdminApp;
  logLevel?: string;
  /** How often an idle stream sends a keep-alive comment and re-checks for events. */
  pingIntervalMs?: number;
}

export type Service = Awaited<ReturnType<typeof createService>>;

export async function createService(options: AppOptions) {
  const { store, auth, chat, gitlab, gitlabEnabled } = options;
  if (gitlabEnabled === false && (gitlab || options.gitlabSignIn || options.plugins?.gitlab))
    throw new Error("GitLab services cannot be registered while GitLab is disabled.");
  // This machine's own accounts serve only the person at it.
  const local = auth.id === "local";
  const github = local ? options.github : undefined;

  /** Unowned task IDs are indistinguishable from missing ones, including for admins. */
  async function ownTask(request: FastifyRequest): Promise<Task> {
    const params = idParams.safeParse(request.params);
    const task = params.success
      ? await store.getTaskForUser(params.data.id, userOf(request))
      : null;
    if (!task) throw new HttpError(404, "not_found", "No such task.");
    return task;
  }

  return {
    ...options,
    github,
    reviews: gitlabEnabled ? options.reviews : undefined,
    /** A factory-wide service token is not proof of a remote caller's personal GitLab access. */
    personalGitLab: local || gitlab?.perUser ? gitlab : undefined,
    /** Which of the models people can choose read pictures. */
    imageModels: await chatImageModels(options.taskModels?.available ?? []),
    /** A chat without a repository can look for the one it needs. */
    findsRepositories: !!(options.discovery && options.privateRepositories && chat),
    /** Whether this service still works with the repository's host. */
    enabled: (repo: Pick<Repo, "scmProvider">) =>
      repo.scmProvider === "github"
        ? !!github
        : repo.scmProvider !== "gitlab" || gitlabEnabled !== false,
    editable: (repo: { readOnly?: boolean } | null) => !!(chat && repo && !repo.readOnly),
    ownTask,
  };
}
