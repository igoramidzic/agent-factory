import { managedWorkspaceRoute, type RepositoryRevision } from "../api-contract";
import type { Task } from "../domain";
import { RepositoryError, type RepositoryAccess } from "../ports/repository";
import {
  supportsWorkspaceRoute,
  type WorkspaceDraft,
  type WorkspaceProvider,
  type WorkspaceRepositories,
} from "../ports/workspace";
import { validateContent } from "./drafts";
import { initialState, parseState } from "./state";

/** A managed turn reads one base plus one validated overlay. A new turn or a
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
      if (!supportsWorkspaceRoute([managedWorkspaceRoute], task.workspaceRoute))
        throw new RepositoryError("unsupported");
      signal.throwIfAborted();
      const state = parseState(task.state);
      const { repo, draft, start, attempt, recovery, diff, others } =
        await ports.workingDraft(task);
      const work =
        !!task.repoId &&
        !task.options.setupEnvironment &&
        (!state.intent || state.intent === "edit");
      const execute = work && ports.shell && !!repo;
      const editable = work && !!repo && !repo.readOnly && !recovery;
      const access = task.repoId ? ports.repositories?.(task, signal) : undefined;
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
            (state.baseSha &&
              (state.baseSha !== revision.sha ||
                (state.baseBranch && state.baseBranch !== revision.ref))) ||
            (state.pinnedProvider && state.pinnedProvider !== revision.provider) ||
            (repo && (repo.id !== task.repoId || repo.scmProvider !== revision.provider))
          )
            throw new RepositoryError("unavailable");
          if (draft) validateContent(revision, draft);
          opened = revision;
          return snapshot;
        },
      };

      // A review fix is authorized only for the selected primary.
      const contextRepositories =
        state.reviewFix?.turn === state.turn
          ? undefined
          : task.options.contextRepos?.map((source) => {
              if (!repository || !ports.repositories) throw new RepositoryError("unavailable");
              const other = others.find(({ id }) => id === source.id);
              return {
                name: source.tla + "/" + source.repo,
                revision: source.revision,
                writable: !!other && !other.readOnly,
                draft: other?.draft,
                repository: ports.repositories(
                  {
                    requesterId: task.requesterId,
                    repoId: source.id,
                    tlaId: source.tlaId,
                    options: { workflow: "conversation" },
                    state: {
                      ...initialState(),
                      baseBranch: source.revision.ref,
                      baseSha: source.revision.sha,
                      pinnedSlug: source.slug,
                      pinnedProvider: source.revision.provider,
                    },
                  },
                  signal,
                ),
              };
            });

      async function head(revision: RepositoryRevision) {
        signal.throwIfAborted();
        if (!repository || !repo || !matches(revision)) throw new RepositoryError("unavailable");
        const current = await repository.resolve(revision.ref).catch(() => null);
        await repository.authorize();
        signal.throwIfAborted();
        return current?.provider === revision.provider ? current.sha : null;
      }
      return {
        id: task.id,
        route: managedWorkspaceRoute,
        repo,
        attempt,
        tools: {
          repository,
          contextRepositories,
          drafts: {
            current: draft,
            start,
            editable,
            recovery,
            diff,
            // A sub-agent that changed nothing has nothing of its own to publish.
            publishable:
              !!repo &&
              !repo.readOnly &&
              ports.publishes(repo.scmProvider) &&
              (!draft || draft.id !== start?.id),
          },
          execution: { ...context, turn: state.turn, enabled: execute },
        },
        executionHead(request) {
          if (
            (request.edit ? !editable || !request.proposal || request.baseline : !execute) ||
            request.draftRevision !== draft?.id ||
            request.digest !== draft?.digest
          )
            throw new RepositoryError("unavailable");
          return head(request.revision);
        },
        draftHead(revision) {
          if (!editable || !draft || !attempt) throw new RepositoryError("unavailable");
          return head(revision);
        },
      };
    },
  };
}
