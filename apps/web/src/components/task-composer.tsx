import { pluginCatalog, pluginIds } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { resolveRepositories } from "@/components/chat-repositories";
import { choiceName, environmentChoices, repoLabel } from "@/lib/environments";
import { EnvironmentManager, EnvironmentPicker } from "@/components/environments";
import { useEnvironments } from "@/hooks/use-environments";
import { ServiceCommandWarning } from "@/components/chat-composer";
import { Composer } from "@/components/composer-dock";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { useDraft } from "@/hooks/use-draft";
import { useChatFiles } from "@/hooks/use-chat-files";
import { navigationCommands, type SlashCommand } from "@/lib/commands";
import type { SelectedRepo } from "@/lib/drafts";
import { errorMessage } from "@/lib/format";
import { currentChoice } from "@/lib/models";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

function SendButton({ busy = false, disabled }: { busy?: boolean; disabled: boolean }) {
  return (
    <Button
      type="submit"
      size="icon"
      aria-label="Send message"
      title="Send message"
      disabled={busy || disabled}
    >
      {busy ? <LoaderIcon className="animate-spin" /> : <ArrowUpIcon />}
    </Button>
  );
}

export function TaskComposer() {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [targets, setTargets] = useState<string[]>([]);
  const draft = useDraft();
  const { text: prompt, setText: setPrompt, repo, clear } = draft;
  const repositories = repo ? [repo, ...(draft.contextRepos ?? [])] : [];

  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const catalog = useWorkspaceCatalog(true);
  const projectId = params.get("project");
  const environmentSupport = catalog.data?.workspaceEnvironments === true;
  const envTrigger = useRef<HTMLButtonElement>(null);
  const environments = useEnvironments(environmentSupport, draft.environment, repositories);
  const unavailable =
    !environmentSupport ||
    environments.checking ||
    !!environments.problem ||
    (targets.length > 0 && !catalog.data?.editingAvailable);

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
    ({ name }) => name !== "/new",
  );
  if (models) commands.unshift(picker.command);
  const choice = models && currentChoice(models, draft);
  const model = choice?.model;
  const effort = choice?.effort;
  const attachments = useChatFiles(
    !!model && !!catalog.data?.imageModels?.includes(model),
    targets.length ? "Choose a single edit target to send attachments." : undefined,
  );
  const create = useMutation({
    gcTime: 0,
    mutationFn: async (prompt: string) => {
      const { current, refs } = await resolveRepositories(client, repositories);
      if (!current.workspaceEnvironments) {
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
        (targets.length && (!draft.environment || !current.editingAvailable))
      )
        throw Error("Review the selected edit targets before sending.");
      const attachment = await attachments.waitForUploads();
      const input = { prompt, ...(model && { model }), ...(effort && { effort }) };
      const chat = {
        ...input,
        ...primary,
        ...(contextRepos.length && { contextRepos }),
        ...(editRepos.length && { editRepos }),
        ...(projectId && { projectId }),
        ...(draft.environment && { environment: draft.environment }),
        turn: {
          intent:
            primary && (current.executionAvailable || current.editingAvailable)
              ? ("edit" as const)
              : ("ask" as const),
          ...(attachment
            ? { attachment }
            : !primary && current.autoSelectAvailable && { autoSelect: true as const }),
        },
      };
      const key = JSON.stringify(chat);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      return client.createConversation({ ...chat, requestId: retry.current.requestId });
    },
    onError: () => {
      if (draft.environment) void environments.list.refetch();
    },
    onSuccess: async (task) => {
      attachments.clear();
      retry.current = null;
      clear(task.id);
      applyTaskChange(queryClient, { kind: "upsert", task });
      // Let the chat subscribe immediately, even if catalog refresh is slow.
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      await navigate(`/c/${task.id}`, { state: "focus-composer" });
    },
  });

  function selectRepositories(next: SelectedRepo[], environment?: typeof draft.environment) {
    setTargets([]);
    draft.setRepositories(next, environment);
    create.reset();
  }

  // Null starts without an environment. Apply a sidebar choice once, never on Back or when the saved list refreshes.
  const location = useLocation();
  const navigation = useNavigationType();
  const requested =
    navigation === NavigationType.Push
      ? (location.state as { newChatEnvironment?: string | null } | null)?.newChatEnvironment
      : undefined;
  const chooseEnvironment = useEffectEvent((id: string | null) => {
    if (id === null) {
      if (!create.isPending) selectRepositories([]);
      return;
    }
    const saved = environments.list.data?.find((item) => item.id === id);
    if (saved && catalog.data && !create.isPending)
      selectRepositories(environmentChoices(saved, catalog.data), { id, version: saved.version });
  });
  useLayoutEffect(() => {
    if (requested !== undefined) chooseEnvironment(requested);
  }, [location.key, requested]);

  const insertPlugin = useEffectEvent(() => {
    const id = pluginIds.find((id) => params.get("plugin") === id);
    if (id && !prompt.trim()) setPrompt("@" + pluginCatalog[id].name + " ");
  });
  useLayoutEffect(() => {
    if (navigation !== NavigationType.Pop || location.key === "default") insertPlugin();
  }, [location.key, navigation]);

  function send() {
    if (
      create.isPending ||
      catalog.isPending ||
      !catalog.data ||
      unavailable ||
      attachments.blocked
    )
      return;
    if (prompt.trim()) create.mutate(prompt.trim());
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      {catalog.data?.unisolatedCommands && <ServiceCommandWarning />}
      {!catalog.isPending && !environmentSupport && (!draft.environment || catalog.isError) && (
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
        name="Start a chat"
        label="Message"
        placeholder="Do anything"
        focusKey={requested !== undefined ? location.key : "new-chat"}
        environmentId={environmentSupport ? environments.selected?.id : undefined}
        value={prompt}
        disabled={create.isPending}
        commands={commands}
        attachments={attachments}
        plugins
        files={
          environmentSupport &&
          !environments.checking &&
          !environments.problem &&
          repositories.every((repo) => repo.ref)
            ? { repositories: repositories.map((repo) => repo.ref!) }
            : undefined
        }
        onChange={setPrompt}
        onSend={send}
        setup={
          // In place from the first paint, before the catalog arrives.
          (catalog.isPending || environmentSupport) && (
            <div
              className="flex min-w-0 flex-wrap items-center gap-x-1 bg-muted px-1.5 py-1 dark:bg-card"
              role="group"
              aria-label="Chat setup"
            >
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
            </div>
          )
        }
        footer={
          <>
            {models && choice && (
              <ModelPicker
                control={picker.control}
                models={models}
                inChat
                value={choice}
                disabled={create.isPending}
                onChange={(value) => {
                  draft.setModel(value);
                  create.reset();
                }}
              />
            )}
            <SendButton
              busy={create.isPending}
              disabled={
                catalog.isPending ||
                !prompt.trim() ||
                !catalog.data ||
                unavailable ||
                attachments.blocked
              }
            />
          </>
        }
      />
      {targets.length > 0 && (
        <p role="status" className="text-xs text-muted-foreground wrap-anywhere">
          Sends this prompt to {targets.length + 1} linked chats. Each uses its own model calls and
          review. Edit targets include{" "}
          {[
            repo && repoLabel(repo),
            ...repositories.filter((r) => targets.includes(choiceName(r))).map(repoLabel),
          ].join(", ")}
          .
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
      {create.error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(create.error)}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
