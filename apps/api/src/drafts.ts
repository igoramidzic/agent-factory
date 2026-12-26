/** What a chat changed, and the ways to keep it or publish it without a new turn. */

import {
  branchIssue,
  draftActionSchema,
  parseChanges,
  parseState,
  publicationActionSchema,
  taskChangesQuerySchema,
  taskRepositoryQuerySchema,
  type ChatRepository,
  type DraftAction,
  type ShownPublication,
  type Task,
  type TaskChanges,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import { READ_MS } from "./catalog";
import { HttpError } from "./errors";
import { parse } from "./http";
import type { Service } from "./service";

/** Asked before the agent starts on a push, which would only be refused at its end. */
export function requireCurrentBranch({ draft }: TaskChanges) {
  const issue = draft && branchIssue(draft);
  if (!issue) return;
  const { ref } = draft.base;
  throw new HttpError(
    409,
    "conflict",
    issue === "moved"
      ? `${ref} has changed on the code host since this chat last pushed to it. Start a new chat to work on the latest.`
      : `${ref} is no longer on the code host, so this can’t be pushed.`,
  );
}

/** What was changed, without any of the code: that is shown once the code host still allows it. */
function summarizeChanges({ files, draft, ...changes }: TaskChanges): TaskChanges {
  const named = (diffs: TaskChanges["files"]) => diffs.map((file) => ({ ...file, diff: null }));
  const receipt = (action: ShownPublication | undefined) =>
    action?.evidence ? { ...action, evidence: { ...action.evidence, diff: null } } : action;
  return {
    ...changes,
    files: named(files),
    draft: draft && {
      ...draft,
      headSha: draft.base.sha,
      publication: receipt(draft.publication),
      published: receipt(draft.published),
      allChanges: draft.allChanges && named(draft.allChanges),
      latest: named(draft.latest),
      partial: draft.partial && { ...draft.partial, files: named(draft.partial.files) },
      checks: [],
    },
  };
}

export type Drafts = ReturnType<typeof createDrafts>;

export function createDrafts(service: Service) {
  const { store, chat, privateRepositories, storeDraft, submitPublication } = service;

  /** The chat as if it worked in the repository, which it does or holds besides. */
  async function inRepository(chatTask: Task, { tla, repo }: Partial<ChatRepository>) {
    const working = repo && chatTask.repoId ? await store.getRepo(chatTask.repoId) : null;
    if (!repo || (working?.tlaKey === tla && working?.name === repo)) return chatTask;
    const source = chatTask.options.contextRepos?.find((r) => r.tla === tla && r.repo === repo);
    if (!source) throw new HttpError(404, "not_found", "This chat does not hold that repository.");
    return {
      ...chatTask,
      repoId: source.id,
      tlaId: source.tlaId,
      state: {
        ...parseState(chatTask.state),
        baseBranch: source.revision.ref,
        baseSha: source.revision.sha,
        pinnedConversation: true,
        pinnedSlug: source.slug,
        pinnedProvider: source.revision.provider,
      },
    };
  }

  return {
    /** Only once the code host still lets the person read the repository. */
    async read(
      chatTask: Task,
      {
        action,
        repository = {},
        summary = false,
      }: { action?: DraftAction; repository?: Partial<ChatRepository>; summary?: boolean } = {},
    ): Promise<TaskChanges> {
      const task = await inRepository(chatTask, repository);
      if (
        task.options.workflow !== "conversation" ||
        !privateRepositories ||
        !storeDraft ||
        (action && (!chat || task.options.setupEnvironment))
      )
        throw new HttpError(409, "conflict", "Drafts are unavailable.");
      const access = privateRepositories(task, AbortSignal.timeout(READ_MS));
      const { baseSha, baseBranch } = parseState(task.state);
      let head: string | null = null;
      try {
        if (!summary && baseSha && baseBranch) {
          head = (await access.resolve(baseBranch).catch(() => null))?.sha ?? null;
          // A missing branch must not hide a still-authorized pinned commit.
          if (!head) await access.open();
        }
        await access.authorize();
      } catch {
        throw new HttpError(403, "forbidden", "Repository access unavailable.");
      }
      const changes = await storeDraft(
        task.id,
        task.requesterId,
        head,
        action,
        task === chatTask ? undefined : (task.repoId ?? undefined),
      );
      const { draft } = changes;
      if (draft && !chat) draft.editable = false;
      if (draft?.editable && submitPublication && chat?.publishes.includes(draft.base.provider))
        draft.publishable = true;
      return summary ? summarizeChanges(changes) : changes;
    },
  };
}

export function registerDrafts(api: FastifyInstance, service: Service, drafts: Drafts) {
  const { store, ownTask, storeDraft, submitPublication } = service;

  api.post("/tasks/:id/publication", async (request) => {
    const task = await ownTask(request);
    const input = parse(publicationActionSchema, request.body);
    const { workflow, setupEnvironment } = task.options;
    if (!submitPublication || workflow !== "conversation" || setupEnvironment)
      throw new HttpError(409, "conflict", "Publication unavailable.");
    if (input.action !== "stop") {
      const repository = parse(taskRepositoryQuerySchema, request.query);
      const changes = await drafts.read(task, { repository });
      if (input.action !== "reconcile" && !changes.draft?.publishable)
        throw new HttpError(409, "conflict", "Publication unavailable.");
      if (input.action === "prepare") requireCurrentBranch(changes);
    }
    await submitPublication(task.id, task.requesterId, input);
    return drafts.read((await store.getTask(task.id))!);
  });

  api.post("/tasks/:id/draft", async (request) =>
    drafts.read(await ownTask(request), {
      action: parse(draftActionSchema, request.body),
      repository: parse(taskRepositoryQuerySchema, request.query),
    }),
  );

  api.get("/tasks/:id/changes", async (request): Promise<TaskChanges> => {
    const task = await ownTask(request);
    if (task.options.workflow === "conversation" && storeDraft) {
      const { summary, ...repository } = parse(taskChangesQuerySchema, request.query);
      return drafts.read(task, { repository, summary: !!summary });
    }
    const checkpoint = await store.loadCheckpoint(task.id);
    const { baseBranch, baseSha, pullRequest, branch } = parseState(task.state);
    return {
      baseBranch,
      baseSha: checkpoint?.baseSha ?? baseSha,
      branch:
        task.result && "branch" in task.result
          ? task.result.branch
          : (pullRequest?.branch ?? branch),
      files: parseChanges(checkpoint?.patch ?? ""),
    };
  });
}
