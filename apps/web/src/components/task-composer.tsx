import {
  builtInSkills,
  planRequest,
  mentionablePlugins,
  pluginCatalog,
  skillCommand,
} from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  NavigationType,
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
} from "react-router";
import { notice } from "@/lib/notice";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ModelPicker, useModelCommand } from "@/components/model-picker";
import { planCommand, PlanMode } from "@/components/plan";
import { resolveRepositories } from "@/components/chat-repositories";
import { ProjectSuggestions } from "@/components/project-suggestions";
import { BranchPicker } from "@/components/branch-picker";
import { ProjectDialog, ProjectPicker } from "@/components/projects";
import { projectsKey, useProjects } from "@/hooks/use-projects";
import { ServiceCommandWarning } from "@/components/composer-action";
import { Composer } from "@/components/composer-dock";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { useDraft } from "@/hooks/use-draft";
import { useChatFiles } from "@/hooks/use-chat-files";
import { navigationCommands, type SlashCommand } from "@/lib/commands";
import type { CatalogResponse, ChatRepository, Project } from "@af/core/api-contract";
import type { SelectedRepo } from "@/lib/drafts";
import { errorMessage } from "@/lib/format";
import { currentChoice } from "@/lib/models";
import { planChoice } from "@/lib/plans";
import {
  draftRepositories,
  ownRepositories,
  projectChoices,
  projectsAvailable,
} from "@/lib/projects";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

const withBranch = (ref: ChatRepository, repo: SelectedRepo | undefined) => ({
  ...ref,
  ...(repo?.branch && { baseBranch: repo.branch }),
});

const defaultBranch = ({ tla, repo }: ChatRepository, catalog: CatalogResponse) =>
  catalog.tlas.find(({ key }) => key === tla)?.repos.find(({ name }) => name === repo)
    ?.defaultBranch;

export function TaskComposer() {
  const { client, user } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const draft = useDraft();
  const { text: prompt, setText: setPrompt, clear } = draft;

  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const catalog = useWorkspaceCatalog(true);
  const supported = projectsAvailable(catalog.data);
  const projectTrigger = useRef<HTMLButtonElement>(null);
  const projects = useProjects(catalog.data, supported, draft.project);
  const project = projects.selected;
  const repositories = draftRepositories(
    project,
    draft.repo ? [draft.repo, ...(draft.contextRepos ?? [])] : [],
    catalog.data,
  );
  const repo = repositories[0];
  const unavailable = !supported || projects.checking || !!projects.problem;

  /** None of them takes a push from this person. */
  const readOnly =
    !!repo &&
    repositories.every((repo) =>
      catalog.data?.tlas.some(
        (tla) =>
          (!repo.ref || tla.key === repo.ref.tla) &&
          tla.repos.some(
            (r) => r.readOnly && r.slug === repo.slug && (!repo.ref || r.name === repo.ref.repo),
          ),
      ),
    );
  const models = catalog.data?.taskModels;
  const picker = useModelCommand();
  const commands: SlashCommand[] = navigationCommands((to) => void navigate(to)).filter(
    ({ name }) => name !== "/new",
  );
  const { planning, on } = planChoice({}, [], draft);
  commands.unshift(planCommand(on, (next) => draft.setPlanning(next || undefined)));
  if (models) commands.unshift(picker.command);
  // `/plan` stays in the message. Alone it has nothing to say, and only turns the mode on.
  const asked = planRequest(prompt);
  const message = prompt.trim();
  const choice = models && currentChoice(models, draft);
  const model = choice?.model;
  const effort = choice?.effort;
  const attachments = useChatFiles(!!model && !!catalog.data?.imageModels?.includes(model));
  const hasMessage = !!(asked ?? message) || attachments.entries.length > 0;
  const [stopAsked, setStopAsked] = useState(false);
  const create = useMutation({
    gcTime: 0,
    mutationFn: async (prompt: string) => {
      const [{ current, refs }, latest] = await Promise.all([
        resolveRepositories(client, repositories),
        draft.project ? client.projects() : undefined,
      ]);
      if (!projectsAvailable(current)) {
        queryClient.setQueryData(["catalog"], current);
        throw new Error("Chat settings changed. Review your message before sending.");
      }
      if (model && !current.taskModels?.available.includes(model)) {
        queryClient.setQueryData(["catalog"], current);
        throw new Error("That model is no longer available. Check the model and try again.");
      }
      if (latest) {
        queryClient.setQueryData(projectsKey(user.id), latest);
        const now = latest.find(({ id }) => id === draft.project);
        if (!now) throw new Error("This project no longer exists. Choose another project.");
        // A chat with other repositories than the project's would miss its tools.
        if (!ownRepositories(now, repositories))
          throw new Error("This project's repositories changed. Check them, then send again.");
      }
      const [primary, ...contextRepos] = refs.map((ref, i) => withBranch(ref, repositories[i]));
      const attachment = await attachments.waitForUploads();
      const input = { prompt, ...(model && { model }), ...(effort && { effort }) };
      const chat = {
        ...input,
        ...primary,
        ...(contextRepos.length && { contextRepos }),
        ...(draft.project && { projectId: draft.project }),
        turn: {
          intent:
            primary && (current.executionAvailable || current.editingAvailable)
              ? ("edit" as const)
              : ("ask" as const),
          ...(planning && { planning }),
          ...(attachment
            ? { attachment }
            : !primary && current.autoSelectAvailable && { autoSelect: true as const }),
        },
      };
      const key = JSON.stringify(chat);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      return client.createConversation({ ...chat, requestId: retry.current.requestId });
    },
    onSuccess: async (task) => {
      attachments.clear();
      retry.current = null;
      clear(task.id);
      applyTaskChange(queryClient, { kind: "upsert", task });
      if (stopAsked)
        client
          .cancel(task.id)
          .then((task) => applyTaskChange(queryClient, { kind: "upsert", task }), notice.failure);
      // Let the chat subscribe immediately, even if catalog refresh is slow.
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      await navigate(`/c/${task.id}`, { state: "focus-composer" });
    },
    onError: () => setStopAsked(false),
  });

  function choose(next: Project | undefined, choices?: SelectedRepo[]) {
    const own = next && catalog.data ? projectChoices(next, catalog.data) : [];
    draft.setRepositories(choices ?? own, next?.id);
    create.reset();
  }

  // Null starts without a project. Apply a sidebar choice once, never on Back or when the saved list refreshes.
  const location = useLocation();
  const navigation = useNavigationType();
  const passed =
    navigation === NavigationType.Push
      ? (location.state as { newChatProject?: string | null; newChatSkill?: string } | null)
      : null;
  const requested = passed?.newChatProject;
  const chooseRequested = useEffectEvent((id: string | null) => {
    const next = projects.list.data?.find((item) => item.id === id);
    if ((next || id === null) && !create.isPending) choose(next);
  });
  useLayoutEffect(() => {
    if (requested !== undefined) chooseRequested(requested);
  }, [location.key, requested]);

  const linked = params.get("skill");
  const insertMention = useEffectEvent(() => {
    if (prompt.trim()) return;
    const id = mentionablePlugins.find((id) => params.get("plugin") === id);
    const skill = passed?.newChatSkill ?? linked;
    if (id) setPrompt("@" + pluginCatalog[id].name + " ");
    else if (skill && skillCommand("/" + skill) === skill) setPrompt("/" + skill + " ");
  });
  useLayoutEffect(() => {
    if (navigation !== NavigationType.Pop || location.key === "default") insertMention();
  }, [location.key, navigation]);
  // An older link names a skill of the person's own. Analytics records addresses, so it goes.
  const named = !!linked && !builtInSkills.some(({ name }) => name === linked);
  useEffect(() => {
    if (named) void navigate("/", { replace: true });
  }, [named, navigate]);

  function send() {
    if (asked === "" && !hasMessage) {
      draft.setPlanning(true);
      setPrompt("");
      return;
    }
    if (
      create.isPending ||
      catalog.isPending ||
      !catalog.data ||
      unavailable ||
      attachments.blocked
    )
      return;
    if (hasMessage) create.mutate(message);
  }

  return (
    <div className="relative grid min-w-0 grid-cols-1 gap-2">
      {catalog.data?.unisolatedCommands && <ServiceCommandWarning />}
      {!catalog.isPending && !supported && (!draft.project || catalog.isError) && (
        <Alert variant="destructive">
          <AlertDescription>
            Could not load the chat workspace. Your message is saved.
          </AlertDescription>
          <Button type="button" variant="outline" size="sm" onClick={() => void catalog.refetch()}>
            Try again
          </Button>
        </Alert>
      )}
      {/* Kept on this page, not in the shared box, so navigation always unmounts the dialog. */}
      {catalog.data && projects.creating && !create.isPending && (
        <ProjectDialog
          catalog={catalog.data}
          trigger={projectTrigger}
          onClose={() => projects.setCreating(false)}
          onSaved={(project) => choose(project)}
        />
      )}
      <Composer
        name="Start a chat"
        label="Message"
        placeholder={planning ? "Describe what to plan" : "Describe a task or ask a question"}
        focusKey={requested !== undefined ? location.key : "new-chat"}
        projectId={supported ? project?.id : undefined}
        value={prompt}
        disabled={create.isPending}
        commands={commands}
        attachments={attachments}
        plugins
        files={
          supported &&
          !projects.checking &&
          !projects.problem &&
          repositories.every((repo) => repo.ref)
            ? { repositories: repositories.map((repo) => withBranch(repo.ref!, repo)) }
            : undefined
        }
        onChange={setPrompt}
        onSend={send}
        place={
          // In place from the first paint, before the catalog arrives.
          (catalog.isPending || supported) && (
            <div className="flex min-w-0 items-center gap-1" role="group" aria-label="Chat setup">
              <ProjectPicker
                trigger={projectTrigger}
                manager={projects}
                catalog={catalog.data}
                repositories={repositories}
                selection={draft.project}
                choose={choose}
                disabled={create.isPending}
              />
              {catalog.data?.branches &&
                !unavailable &&
                repositories.length > 0 &&
                repositories.every((repo) => repo.ref && repo.slug) && (
                  <BranchPicker
                    key={project?.id}
                    repositories={repositories.map(({ ref, branch }) => ({
                      ref: ref!,
                      branch: branch ?? defaultBranch(ref!, catalog.data),
                    }))}
                    disabled={create.isPending}
                    onChoose={(index, branch, isDefault) =>
                      choose(
                        project,
                        repositories.map((repo, i) =>
                          i === index ? { ...repo, branch: isDefault ? undefined : branch } : repo,
                        ),
                      )
                    }
                  />
                )}
            </div>
          )
        }
        action={{
          label: "Send message",
          text: message,
          // Until the chat's own page takes over the box.
          busy: create.isPending || create.isSuccess,
          // It has nothing to stop until the chat exists.
          onStop: create.isPending || create.isSuccess ? () => setStopAsked(true) : undefined,
          stopping: stopAsked,
          disabled: false,
          resume: false,
          canSend:
            !create.isPending &&
            !catalog.isPending &&
            hasMessage &&
            !!catalog.data &&
            !unavailable &&
            !attachments.blocked,
        }}
        settings={
          <>
            {models && choice && (
              <ModelPicker
                control={picker.control}
                models={models}
                chevron
                value={choice}
                disabled={create.isPending}
                onChange={(value) => {
                  draft.setModel(value);
                  create.reset();
                }}
              />
            )}
            {on && (
              <PlanMode
                disabled={create.isPending}
                onOff={() => {
                  if (asked !== undefined) setPrompt(asked);
                  draft.setPlanning(undefined);
                }}
              />
            )}
          </>
        }
      />
      {draft.project && readOnly && !projects.problem && (
        <p role="status" className="text-xs text-muted-foreground">
          {repositories.length > 1
            ? "You can’t push to these repositories, so changes stay in the chat."
            : "You can’t push to this repository, so changes stay in the chat."}
        </p>
      )}
      {catalog.data && projects.problem && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        >
          {projects.problem}
          {!supported && (
            <Button type="button" size="sm" variant="outline" onClick={() => choose(undefined)}>
              Clear project
            </Button>
          )}
        </div>
      )}
      {catalog.data && draft.model && draft.model !== model && !create.error && (
        <p role="status" className="text-xs text-muted-foreground">
          Your saved model is unavailable. The current default will be used.
        </p>
      )}
      {create.error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(create.error)}</AlertDescription>
        </Alert>
      )}
      {supported && project && catalog.data?.projectSuggestions && (
        <ProjectSuggestions
          key={project.id}
          projectId={project.id}
          repositories={project.repositories.length}
          model={{ ...(model && { model }), ...(effort && { effort }) }}
          disabled={create.isPending}
        />
      )}
    </div>
  );
}
