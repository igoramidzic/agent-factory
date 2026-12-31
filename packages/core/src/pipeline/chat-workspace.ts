import type { RepositoryRevision } from "../api-contract";
import type { Task } from "../domain";
import { RepositoryError, type RepositoryAccess } from "../ports/repository";
import type {
  RepositoryDraft,
  WorkspaceDraft,
  WorkspaceProvider,
  WorkspaceRepositories,
} from "../ports/workspace";
import { validateContent } from "./drafts";
import { repositoryFolders, sourcesBeside } from "./shared-checkout";
import { initialState, parseState } from "./state";

/** A managed turn reads one base plus one validated overlay in each repository. A new turn or a
 * resumed command opens a fresh view from the persisted checkpoint. */
export function managedWorkspaces(ports: {
  repositories?: WorkspaceRepositories;
  workingDraft(task: Task): Promise<WorkspaceDraft>;
  /** Whether chats run shell commands here. Reading and editing need no shell. */
  shell: boolean;
  /** Whether this deployment can push for a provider. */
  publishes(provider: string): boolean;
}): WorkspaceProvider {
  return {
    async open(task, context, signal) {
      signal.throwIfAborted();
      const state = parseState(task.state);
      const { others, ...working } = await ports.workingDraft(task);
      const { repo } = working;
      const work =
        !!task.repoId &&
        !task.options.setupEnvironment &&
        (!state.intent || state.intent === "edit");
      const execute = work && ports.shell && !!repo;

      /** One repository at the commit that `scope` pins, with what the chat changed in it. */
      function hold(scope: Parameters<WorkspaceRepositories>[0], held: RepositoryDraft) {
        const { repo, draft, start, attempt, recovery, published, diff } = held;
        const pinned = parseState(scope.state);
        const access = scope.repoId ? ports.repositories?.(scope, signal) : undefined;
        let opened: RepositoryRevision | undefined;
        const matches = (revision: RepositoryRevision) =>
          opened?.sha === revision.sha &&
          opened.ref === revision.ref &&
          opened.provider === revision.provider;
        const repository: RepositoryAccess | undefined = access && {
          metrics: access.metrics,
          resolve: (ref) => access.resolve(ref),
          authorize: () => access.authorize(),
          async open(options) {
            const snapshot = await access.open(options);
            const { revision } = snapshot;
            if (
              (opened && !matches(revision)) ||
              (pinned.baseSha &&
                (pinned.baseSha !== revision.sha ||
                  (pinned.baseBranch && pinned.baseBranch !== revision.ref))) ||
              (pinned.pinnedProvider && pinned.pinnedProvider !== revision.provider) ||
              (repo && (repo.id !== scope.repoId || repo.scmProvider !== revision.provider))
            )
              throw new RepositoryError("unavailable");
            if (draft) validateContent(revision, draft);
            opened = revision;
            return snapshot;
          },
        };
        return {
          repo,
          draft,
          attempt,
          repository,
          drafts: {
            current: draft,
            start,
            // Whether the person can push there is asked when they publish. A draft stays in the chat.
            editable: work && !!repo && !recovery,
            recovery,
            published,
            diff,
            readOnly: !!repo?.readOnly,
            // A sub-agent that changed nothing has nothing of its own to publish.
            publishable:
              !!repo &&
              !repo.readOnly &&
              ports.publishes(repo.scmProvider) &&
              (!draft || draft.id !== start?.id),
          },
          /** Where its branch is now. Without `revision`: the one that was read. */
          async head(revision = opened) {
            signal.throwIfAborted();
            if (!repository || !repo || !revision || !matches(revision))
              throw new RepositoryError("unavailable");
            const current = await repository.resolve(revision.ref).catch(() => null);
            await repository.authorize();
            signal.throwIfAborted();
            const headSha = current?.provider === revision.provider ? current.sha : null;
            return { revision, headSha };
          },
        };
      }

      const home = hold(task, working);
      const holds = new Map<string, typeof home>();
      const names = new Map<string, string>();
      if (task.repoId) {
        holds.set(task.repoId, home);
        names.set(task.repoId, repo ? repo.tlaKey + "/" + repo.name : "repository");
      }
      const sources = sourcesBeside(task, state);
      for (const source of sources) {
        if (!home.repository) throw new RepositoryError("unavailable");
        const { ref, sha, provider } = source.revision;
        const scope = {
          requesterId: task.requesterId,
          repoId: source.id,
          tlaId: source.tlaId,
          options: { workflow: "conversation" as const },
          state: {
            ...initialState(),
            baseBranch: ref,
            baseSha: sha,
            pinnedSlug: source.slug,
            pinnedProvider: provider,
          },
        };
        // One that is gone from the catalog says so when it is opened.
        const gone = {
          repo: null,
          recovery: false,
          attempt: false,
          diff: () => Promise.resolve([]),
        };
        names.set(source.id, source.tla + "/" + source.repo);
        holds.set(
          source.id,
          hold(scope, others.find(({ repo }) => repo?.id === source.id) ?? gone),
        );
      }
      const folders = repositoryFolders([...names.values()]);
      const places = [...holds]
        .map(([id, { repository, drafts }]) => {
          const name = names.get(id)!;
          return { id, name, folder: folders.get(name)!, repository: repository!, drafts };
        })
        // None comes first because the chat happens to be recorded in it.
        .sort((a, b) => (a.folder < b.folder ? -1 : 1));

      return {
        id: task.id,
        repo,
        repos: [...holds.values()].flatMap(({ repo }) => repo ?? []),
        tools: {
          repository: home.repository,
          ...(sources.length && { places }),
          drafts: home.drafts,
          execution: { ...context, turn: state.turn, enabled: execute },
        },
        edited: new Map(
          [...holds].flatMap(([id, { attempt, draft }]) => (attempt && draft ? [[id, draft]] : [])),
        ),
        async executionHead(request) {
          const { place, edit } = request;
          const target = place ? holds.get(place.repository) : home;
          const same = (id: string, draft: { id?: string; digest?: string } | undefined) => {
            const held = holds.get(id);
            return !!held && held.draft?.id === draft?.id && held.draft?.digest === draft?.digest;
          };
          if (
            !target?.repo ||
            (edit ? !target.drafts.editable || !request.proposal || request.baseline : !execute) ||
            target.draft?.id !== request.draftRevision ||
            target.draft?.digest !== request.digest ||
            place?.repositories?.some(({ id, draft }) => !same(id, draft))
          )
            throw new RepositoryError("unavailable");
          const { headSha } = await target.head(request.revision);
          return { slug: target.repo.slug, headSha };
        },
        async draftHead(repository) {
          const target = holds.get(repository);
          if (!target?.drafts.editable || !target.draft || !target.attempt)
            throw new RepositoryError("unavailable");
          return target.head();
        },
      };
    },
  };
}
