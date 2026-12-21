import { managedWorkspaceRoute, type RepositoryRevision } from "../api-contract";
import type { Task } from "../domain";
import { RepositoryError, type RepositoryAccess } from "../ports/repository";
import {
  supportsWorkspaceRoute,
  type WorkspaceDraft,
  type WorkspaceProvider,
  type WorkspaceRepositories,
} from "../ports/workspace";
import { allowsDevProcessCommand, type DevProcessRepos } from "../ports/execution";
import { validateContent } from "./drafts";
import { initialState, parseState } from "./state";

/** A managed turn reads one base plus one validated overlay. A new turn or a
 * resumed command opens a fresh view from the persisted checkpoint. */
export function managedWorkspaces(ports: {
  repositories?: WorkspaceRepositories;
  workingDraft(task: Task): Promise<WorkspaceDraft>;
  execution: boolean;
  editing: boolean;
  gitlabDraftsOnly?: boolean;
  devProcessRepos?: DevProcessRepos;
  publication?: boolean;
}): WorkspaceProvider {
  return {
    async open(task, context, signal) {
      if (!supportsWorkspaceRoute([managedWorkspaceRoute], task.workspaceRoute))
        throw new RepositoryError("unsupported");
      signal.throwIfAborted();
      const state = parseState(task.state);
      const { repo, draft, attempt, recovery, diff } = await ports.workingDraft(task);
      const work =
        !!task.repoId &&
        !task.options.setupEnvironment &&
        (!state.intent || state.intent === "edit");
      const gitlabOnly = ports.gitlabDraftsOnly || !!ports.devProcessRepos;
      const execute =
        work &&
        ports.execution &&
        !ports.gitlabDraftsOnly &&
        (!draft || ports.editing) &&
        (!ports.devProcessRepos ||
          allowsDevProcessCommand(ports.devProcessRepos, repo, task.environment));
      const editable =
        work &&
        ports.editing &&
        !!repo &&
        !repo.readOnly &&
        !recovery &&
        (execute || (gitlabOnly && repo.scmProvider === "gitlab"));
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
        async open() {
          const snapshot = await access.open();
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
              return {
                name: source.tla + "/" + source.repo,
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
            editable,
            recovery,
            diff,
            ...(gitlabOnly && { gitlabOnly: { publication: !!ports.publication } }),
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
