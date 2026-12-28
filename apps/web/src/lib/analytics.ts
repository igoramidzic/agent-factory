/**
 * What people use, for FullStory. Nothing is loaded or sent unless the deployment has an
 * organization ID (AF_FULLSTORY_ORG_ID).
 *
 * Send what was done, never what it was about: IDs, counts, fixed choices and model names, but
 * no text, title, name, path, address or repository. The page itself is not captured, because
 * `index.html` puts `fs-exclude` on it.
 */
import { ApiError, isAbortError, type AgentFactoryClient } from "@af/client/browser";
import type { MeResponse } from "@af/core/api-contract";
import { Fullstory, init, isInitialized } from "@fullstory/browser";
import { matchPath } from "react-router";

type Properties = Record<string, string | number | boolean | readonly string[] | undefined>;

let running = false;
/** A shared chat was open since this page loaded. Its link is a secret, and capture includes addresses. */
let withheld = false;

/** Analytics may never break what it watches. */
function quietly(send: () => void) {
  try {
    send();
  } catch {
    // Usage of this moment is lost, and nothing else.
  }
}

const PAGES: Record<string, string> = {
  "/": "New Chat",
  "/c/:id": "Chat",
  "/projects": "Projects",
  "/artifacts": "Artifacts",
  "/artifacts/:id": "Artifact",
  "/reviews": "Reviews",
  "/reviews/:project/:iid": "Review",
  "/settings": "Settings",
  "/settings/memory": "Memory",
  "/settings/skills": "Skills",
  "/settings/plugins": "Plugins",
  "/jira": "Jira",
};

/** Starts capture for someone who is signed in. `path` is where they are, without the base path. */
export function startAnalytics(orgId: string, user: MeResponse["user"], path: string) {
  if (matchPath("/s/:token", path)) withheld = true;
  if (withheld || running) return;
  quietly(() => {
    if (isInitialized()) Fullstory("restart");
    else init({ orgId });
    running = true;
    Fullstory("setIdentity", { uid: user.id, properties: { is_admin: user.isAdmin } });
  });
}

/** Ends capture, so the next person to sign in here is not taken for this one. */
export function stopAnalytics() {
  if (!running) return;
  running = false;
  quietly(() => Fullstory("shutdown"));
}

export function trackPage(path: string) {
  if (matchPath("/s/:token", path)) {
    withheld = true;
    return stopAnalytics();
  }
  const page = Object.keys(PAGES).find((pattern) => matchPath(pattern, path));
  if (!running || !page) return;
  quietly(() =>
    Fullstory("setProperties", { type: "page", properties: { pageName: PAGES[page] } }),
  );
}

/** Records that a feature was used. See the top of this file for what may be in `properties`. */
export function track(name: string, properties: Properties = {}) {
  if (!running) return;
  const known = Object.entries(properties).filter(([, value]) => value !== undefined);
  quietly(() => Fullstory("trackEvent", { name, properties: Object.fromEntries(known) }));
}

type Used = [name: string, properties?: Properties] | undefined;
type Reports = {
  [K in keyof AgentFactoryClient]:
    | ((
        result: Awaited<ReturnType<AgentFactoryClient[K]>>,
        ...args: Parameters<AgentFactoryClient[K]>
      ) => Used)
    // It only reads, or happens along the way of something that is recorded.
    | null;
};

/**
 * What each call to the API says about the use of a feature, once it worked. Every call has to be
 * here, so a new one does not compile before someone decides whether it is worth recording.
 */
const REPORTS: Reports = {
  createConversation: (task, chat) => [
    "Chat Started",
    {
      chat_id: task.id,
      project_id: chat.projectId,
      model: chat.model,
      effort: chat.effort,
      repositories: (chat.repo ? 1 : 0) + (chat.contextRepos?.length ?? 0),
      chosen_branches: [chat, ...(chat.contextRepos ?? [])].filter((repo) => repo.baseBranch)
        .length,
      has_files: !!chat.turn?.attachment,
      plan_mode: !!chat.turn?.planning,
      is_project_setup: !!chat.setupEnvironment,
    },
  ],
  createTask: (task) => ["Task Started", { chat_id: task.id }],
  sendMessage: (task, id, { turn, queue, sideChatId }) =>
    turn?.approvesPlan
      ? ["Plan Accepted", { chat_id: id }]
      : [
          "Message Sent",
          {
            chat_id: id,
            turn: task.turns,
            queued: !!queue,
            has_files: !!turn?.attachment,
            plan_mode: turn?.planning,
            /** Set only where the message changes them. */
            model: turn?.model,
            effort: turn?.effort,
            from_side_chat: !!sideChatId,
            asks_to_publish: !!turn?.publicationRevision,
          },
        ],
  actOnQueuedMessage: (_, id, { action }) => ["Queued Message Changed", { chat_id: id, action }],
  cancel: (_, id) => ["Chat Stopped", { chat_id: id }],
  setArchived: (_, id, archived) => [archived ? "Chat Archived" : "Chat Restored", { chat_id: id }],
  renameTask: (_, id) => ["Chat Renamed", { chat_id: id }],
  deleteTask: (_, id) => ["Chat Deleted", { chat_id: id }],
  setChatRepositories: (_, id, { repositories }) => [
    repositories.some((repo) => repo.baseBranch)
      ? "Chat Branch Changed"
      : "Chat Repositories Changed",
    { chat_id: id, repositories: repositories.length },
  ],
  askSideChat: (_, id, { model, effort }) => ["Side Chat Asked", { chat_id: id, model, effort }],
  shareChat: (_, id) => ["Chat Shared", { chat_id: id }],
  stopSharingChat: (_, id) => ["Chat Sharing Stopped", { chat_id: id }],
  saveFeedback: (_, id, { seq, rating, reasons, details }) => {
    const about = seq === null ? "chat" : "response";
    return rating === null
      ? ["Feedback Removed", { chat_id: id, about }]
      : ["Feedback Given", { chat_id: id, about, rating, reasons, has_details: !!details }];
  },

  // "prepare" only makes the preview, and the others settle a push that is already recorded.
  publication: (_, id, { action }) =>
    action === "confirm" || action === "stop"
      ? [action === "confirm" ? "Publication Confirmed" : "Publication Stopped", { chat_id: id }]
      : undefined,
  draftAction: (_, id, { action }) => ["Draft Changed", { chat_id: id, action }],

  saveProject: (project, { id, instructions }) => [
    id ? "Project Updated" : "Project Created",
    {
      project_id: project.id,
      repositories: project.repositories.length,
      profile: project.profile,
      has_instructions: !!instructions,
    },
  ],
  deleteProject: (_, id) => ["Project Deleted", { project_id: id }],
  startSuggestion: (task, projectId) => [
    "Suggestion Started",
    { chat_id: task.id, project_id: projectId },
  ],
  dismissSuggestion: (_, projectId) => ["Suggestion Dismissed", { project_id: projectId }],

  askReview: (_, { job }) => ["Review Question Asked", { about_ci_job: !!job }],
  fixReview: ({ taskId }, { selection }) => [
    "Review Fix Started",
    { chat_id: taskId, about: selection.kind === "discussions" ? "discussions" : "ci_job" },
  ],
  discussionAction: ({ status }, { action }) =>
    action === "check" ? undefined : ["Review Discussion Changed", { action, status }],

  changeMemories: (_, { remember, forget }) => [
    "Memories Changed",
    { remembered: remember?.length ?? 0, forgotten: forget?.length ?? 0 },
  ],
  askMemory: ({ update }) => ["Memory Assistant Asked", { changed_memories: !!update }],
  setMemoryEnabled: (_, enabled) => ["Memory Switched", { enabled }],
  clearMemories: () => ["Memories Cleared"],
  saveSkill: ({ automatic }, skill) => [
    "id" in skill ? "Skill Updated" : "Skill Created",
    { automatic },
  ],
  deleteSkill: () => ["Skill Deleted"],
  connectPlugin: (_, plugin) => ["Plugin Connection Started", { plugin }],
  // Going through GitLab's own sign-in leaves the page first, which the settings record.
  connectGitLab: () => ["Plugin Connection Started", { plugin: "gitlab" }],
  disconnectPlugin: (_, plugin) => ["Plugin Disconnected", { plugin }],
  changeJira: (_, { action }) => ["Jira Board Changed", { action }],

  // Answers over time: `use-dictation.ts` records it.
  dictate: null,
  // Runs for every repository each time a chat starts.
  addGitHubRepo: null,
  setGitLabRepo: null,
  // The message says that it has files.
  uploadChatFile: null,
  discardChatUpload: null,

  me: null,
  catalog: null,
  plugins: null,
  pluginActions: null,
  jiraBoard: null,
  reviews: null,
  openReview: null,
  reviewDetail: null,
  reviewDiff: null,
  reviewDiscussions: null,
  reviewTrace: null,
  repositoryFiles: null,
  repositoryBranches: null,
  memories: null,
  skills: null,
  skill: null,
  skillDrafts: null,
  projects: null,
  projectSuggestions: null,
  listTasks: null,
  // Opening what it found is recorded in the command palette.
  searchChats: null,
  getTask: null,
  listEvents: null,
  messageFiles: null,
  documents: null,
  document: null,
  artifacts: null,
  artifact: null,
  chatShare: null,
  sharedChat: null,
  chatFeedback: null,
  taskSource: null,
  taskChanges: null,
  taskChangesSummary: null,
  chatRequests: null,
  taskRequests: null,
  taskRequest: null,
  sideChats: null,
  githubStatus: null,
  gitlabStatus: null,
  streamEvents: null,
  streamTaskUpdates: null,
};

/** The same client, which also records what it is used for. */
export function trackedClient(client: AgentFactoryClient): AgentFactoryClient {
  const calls = client as unknown as Record<string, (...args: unknown[]) => unknown>;
  const tracked = { ...calls };
  for (const [name, report] of Object.entries(REPORTS)) {
    if (!report) continue;
    const describe = report as (...args: unknown[]) => Used;
    tracked[name] = async (...args: unknown[]) => {
      try {
        const result = await calls[name]!(...args);
        quietly(() => {
          const used = describe(result, ...args);
          if (used) track(...used);
        });
        return result;
      } catch (error) {
        // The code only: the message can name a repository or a file.
        if (!isAbortError(error))
          track("Action Failed", {
            action: name,
            ...(error instanceof ApiError && { code: error.code, status: error.status }),
          });
        throw error;
      }
    };
  }
  return tracked as unknown as AgentFactoryClient;
}
