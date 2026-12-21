import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpIcon, LoaderIcon } from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  NavigationType,
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
} from "react-router";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ModelPicker, useModelCommand } from "@/components/model-picker";
import {
  NewChatRepositories,
  RepositoryChoices,
  resolveRepositories,
} from "@/components/chat-repositories";
import { choiceName, environmentChoices } from "@/lib/environments";
import { EnvironmentManager, EnvironmentPicker } from "@/components/environments";
import { useEnvironments } from "@/hooks/use-environments";
import { Composer } from "@/components/composer-dock";
import { useDraft } from "@/hooks/use-draft";
import { navigationCommands, type SlashCommand } from "@/lib/commands";
import { prepareTask, type SelectedRepo } from "@/lib/drafts";
import { errorMessage } from "@/lib/format";
import { currentChoice } from "@/lib/models";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

function SendButton({
  busy = false,
  disabled,
  label = "Start task",
}: {
  busy?: boolean;
  disabled: boolean;
  label?: string;
}) {
  return (
    <Button
      type="submit"
      size="icon"
      aria-label={label}
      title={label}
      className="ml-auto"
      disabled={busy || disabled}
    >
      {busy ? <LoaderIcon className="animate-spin" /> : <ArrowUpIcon />}
    </Button>
  );
}

export function TaskComposer() {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const { client } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [targets, setTargets] = useState<string[]>([]);
  const [missingRepo, setMissingRepo] = useState(false);
  const draft = useDraft();
  const { text: prompt, setText: setPrompt, repo, clear } = draft;
  const repositories = repo ? [repo, ...(draft.contextRepos ?? [])] : [];

  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    staleTime: 60_000,
  });
  // Keep an unsent chat prompt on its original path if support disappears.
  const conversation = catalog.data?.conversationsAvailable === true || draft.conversation === true;
  const workspace = !!(conversation && catalog.data?.chatWorkspace);
  const general = workspace && !repo;
  const submission = prepareTask(draft, general);
  const projectId = workspace ? params.get("project") : null;
  const environmentSupport = workspace && catalog.data?.workspaceEnvironments === true;
  const envTrigger = useRef<HTMLButtonElement>(null);
  const environments = useEnvironments(environmentSupport, draft.environment, repositories);
  const unavailable =
    (environmentSupport && !draft.environment) ||
    !!environments.problem ||
    (targets.length > 0 &&
      (!catalog.data?.editingAvailable ||
        !catalog.data.chatModes ||
        !catalog.data.executionAvailable)) ||
    (conversation && !catalog.data?.conversationsAvailable) ||
    (!workspace && repositories.length > 1);
  const modes = conversation && catalog.data?.chatModes;

  const readOnly =
    repo &&
    catalog.data?.tlas.some(
      (tla) =>
        (!repo.ref || tla.key === repo.ref.tla) &&
        tla.repos.some(
          (r) => r.readOnly && r.slug === repo.slug && (!repo.ref || r.name === repo.ref.repo),
        ),
    );
  const models = catalog.data?.taskModels;
  const picker = useModelCommand();
  const commands: SlashCommand[] = navigationCommands((to) => void navigate(to)).filter(
    ({ name }) => name !== "/new" || params.has("tasks") || params.has("q"),
  );
  if (models && (conversation || models.available.length > 1)) commands.unshift(picker.command);
  const choice = models && currentChoice(models, draft);
  const model = choice?.model;
  const effort =
    models && (conversation || models.available.length > 2) ? choice?.effort : undefined;
  const create = useMutation({
    mutationFn: async (prompt: string) => {
      const { current, refs } = await resolveRepositories(client, repositories);
      if (
        conversation !== !!current.conversationsAvailable ||
        !!modes !== !!current.chatModes ||
        workspace !== !!current.chatWorkspace ||
        (workspace && environmentSupport !== !!current.workspaceEnvironments)
      ) {
        queryClient.setQueryData(["catalog"], current);
        throw new Error("Chat settings changed. Review your message before sending.");
      }
      if (model && !current.taskModels?.available.includes(model)) {
        queryClient.setQueryData(["catalog"], current);
        throw new Error("That model is no longer available. Check the model and try again.");
      }
      const [primary, ...contextRepos] = refs;
      const editRepos = contextRepos.filter((_, index) =>
        targets.includes(choiceName(repositories[index + 1]!)),
      );
      if (
        editRepos.length !== targets.length ||
        (targets.length &&
          (!draft.environment || !current.editingAvailable || !current.executionAvailable))
      )
        throw Error("Review the selected edit targets before sending.");
      const input = { prompt, ...(model && { model }), ...(effort && { effort }) };
      if (!conversation) {
        if (!primary) throw new Error("Choose a repository before sending.");
        return client.createTask({ ...input, ...primary });
      }
      const chat = {
        ...input,
        ...primary,
        ...(contextRepos.length && { contextRepos }),
        ...(editRepos.length && { editRepos }),
        ...(projectId && { projectId }),
        ...(draft.environment && { environment: draft.environment }),
        ...(modes && {
          turn: {
            intent: primary && current.executionAvailable ? ("edit" as const) : ("ask" as const),
          },
        }),
      };
      const key = JSON.stringify(chat);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      return client.createConversation({ ...chat, requestId: retry.current.requestId });
    },
    onError: () => {
      if (draft.environment) void environments.list.refetch();
    },
    onSuccess: async (task) => {
      clear(conversation ? task.id : undefined);
      applyTaskChange(queryClient, { kind: "upsert", task });
      // Let the chat subscribe immediately, even if catalog refresh is slow.
      const refresh = queryClient.invalidateQueries({ queryKey: ["catalog"] });
      if (!conversation) await refresh;
      await navigate(`/c/${task.id}`, { state: conversation ? "focus-composer" : null });
    },
  });

  function selectRepositories(next: SelectedRepo[], environment?: typeof draft.environment) {
    setMissingRepo(false);
    setTargets([]);
    draft.setRepositories(next, environment);
    create.reset();
    if (!workspace) textarea.current?.focus();
  }

  // Apply a sidebar choice once, never on Back or when the saved list refreshes.
  const location = useLocation();
  const navigation = useNavigationType();
  const requested =
    navigation === NavigationType.Push
      ? (location.state as { newChatEnvironment?: string } | null)?.newChatEnvironment
      : undefined;
  const chooseEnvironment = useEffectEvent((id: string) => {
    const saved = environments.list.data?.find((item) => item.id === id);
    if (saved && catalog.data && !create.isPending)
      selectRepositories(environmentChoices(saved, catalog.data), { id, version: saved.version });
  });
  useLayoutEffect(() => {
    if (requested) chooseEnvironment(requested);
  }, [location.key, requested]);

  function send() {
    if (create.isPending || catalog.isPending || !catalog.data || unavailable) return;
    if (submission.kind === "missing-repo") setMissingRepo(true);
    if (submission.kind === "ready") create.mutate(submission.prompt);
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      {!catalog.isPending && !workspace && repositories.length > 1 && (
        <p role="alert" className="text-xs text-destructive">
          This server no longer supports multiple repositories. Clear the selection to choose one.
        </p>
      )}
      {!catalog.isPending && !modes && (
        <p className="text-xs text-muted-foreground">
          {unavailable
            ? "Chat is unavailable. Your unsent message is saved."
            : !conversation
              ? "This server can publish changes automatically according to repository settings."
              : catalog.data?.editingAvailable && !readOnly
                ? "Ask about code, edit a draft or run checks. Publishing is separate."
                : catalog.data?.executionAvailable
                  ? "Ask about code or run checks in an isolated box. Changes are temporary."
                  : "Ask about committed code without running commands or changing files."}
        </p>
      )}
      {/* The dock retains its last setup strip for the slide animation. Keep the
          modal on this page so navigation always unmounts the dialog portal. */}
      {environmentSupport && catalog.data && environments.open && !create.isPending && (
        <EnvironmentManager
          catalog={catalog.data}
          manager={environments}
          repositories={repositories}
          choose={selectRepositories}
          trigger={envTrigger}
        />
      )}
      <Composer
        name={conversation ? "Start a chat" : "Start a task"}
        label={conversation ? "Message" : "Describe a task"}
        placeholder={conversation ? "Do anything" : "What would you like to change?"}
        inputRef={textarea}
        focusKey={requested ? location.key : "new-chat"}
        environmentId={environmentSupport ? environments.selected?.id : undefined}
        describedBy={missingRepo ? "repo-required" : undefined}
        value={prompt}
        disabled={create.isPending}
        commands={commands}
        onChange={(text) => {
          setPrompt(text, conversation);
          if (!text.trim()) setMissingRepo(false);
        }}
        onSend={send}
        setup={
          workspace && (
            <div
              className="flex min-w-0 flex-wrap items-center gap-x-1 bg-muted px-1.5 py-1 dark:bg-card"
              role="group"
              aria-label="Chat setup"
            >
              {environmentSupport && catalog.data && (
                <EnvironmentPicker
                  trigger={envTrigger}
                  targets={targets}
                  setTargets={(names) => {
                    setTargets(names);
                    create.reset();
                  }}
                  manager={environments}
                  catalog={catalog.data}
                  repositories={repositories}
                  selection={draft.environment}
                  choose={selectRepositories}
                  disabled={create.isPending}
                />
              )}
              {!environmentSupport && !draft.environment && (
                <NewChatRepositories
                  selected={repositories}
                  disabled={create.isPending}
                  onChange={selectRepositories}
                />
              )}
            </div>
          )
        }
        footer={
          <>
            {!workspace && (
              <div
                className={
                  models
                    ? "flex min-w-0 items-center gap-1 max-sm:basis-full sm:max-w-[55%]"
                    : "contents"
                }
              >
                <RepositoryChoices
                  selected={repositories}
                  multiple={false}
                  disabled={create.isPending}
                  invalid={missingRepo}
                  onChange={selectRepositories}
                />
              </div>
            )}
            <div className="ml-auto flex min-w-0 items-center gap-1">
              {models && choice && (
                <ModelPicker
                  control={picker.control}
                  models={models}
                  inChat={conversation}
                  value={choice}
                  disabled={create.isPending}
                  onChange={(value) => {
                    draft.setModel(value);
                    create.reset();
                  }}
                />
              )}
              <SendButton
                label={conversation ? "Send message" : "Start task"}
                busy={create.isPending}
                disabled={
                  create.isPending ||
                  catalog.isPending ||
                  submission.kind !== "ready" ||
                  !catalog.data ||
                  unavailable
                }
              />
            </div>
          </>
        }
      />
      {targets.length > 0 && (
        <p role="status" className="text-xs text-muted-foreground wrap-anywhere">
          Sends this prompt to {targets.length + 1} linked chats. Each uses its own model calls and
          review. Edit targets include {[repo && choiceName(repo), ...targets].join(", ")}.
        </p>
      )}
      {draft.environment && readOnly && !environments.problem && (
        <p role="status" className="text-xs text-muted-foreground">
          This repository is read-only. Choose another target to save edits.
        </p>
      )}
      {catalog.data && environments.problem && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        >
          {environments.problem}
          {!environmentSupport && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => selectRepositories([])}
            >
              Clear environment
            </Button>
          )}
        </div>
      )}
      {catalog.data && draft.model && draft.model !== model && !create.error && (
        <p role="status" className="text-xs text-muted-foreground">
          Your saved model is unavailable. The current default will be used.
        </p>
      )}
      {missingRepo && (
        <p id="repo-required" role="alert" className="text-xs text-destructive">
          Choose a repository before sending.
        </p>
      )}
      {create.error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(create.error)}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
