import type { ChatAttachment } from "@af/core/api-contract";
import { ChatTurnControls } from "@/components/chat-turn";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpIcon, LoaderIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ModelPicker } from "@/components/model-picker";
import {
  NewChatRepositories,
  RepositoryChoices,
  resolveRepositories,
} from "@/components/chat-repositories";
import { ProjectPicker } from "@/components/chat-projects";
import { useDraft } from "@/hooks/use-draft";
import { prepareTask, type SelectedRepo } from "@/lib/drafts";
import { errorMessage } from "@/lib/format";
import { currentChoice } from "@/lib/models";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

/** The request, with what it needs underneath. The tour fills in one of its own. */
export function ComposerBox({
  ref,
  describedBy,
  conversation = false,
  value,
  onChange,
  disabled = false,
  readOnly = false,
  autoFocus = false,
  children,
}: {
  ref?: Ref<HTMLTextAreaElement>;
  conversation?: boolean;
  describedBy?: string | undefined;
  value: string;
  onChange?: (text: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-tour="composer"
      className="border bg-card text-card-foreground shadow-xs transition-[border-color,box-shadow] duration-300 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/50"
    >
      <Textarea
        ref={ref}
        aria-label={conversation ? "Message" : "Describe a task"}
        aria-describedby={describedBy}
        autoFocus={autoFocus}
        rows={2}
        maxLength={20000}
        placeholder={
          conversation ? "Describe a task or ask a question" : "What would you like to change?"
        }
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        className="max-h-64 resize-none border-0 px-3 py-3 text-sm focus-visible:ring-0 disabled:bg-transparent md:text-sm dark:bg-transparent dark:disabled:bg-transparent"
        onChange={(event) => onChange?.(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!event.repeat) event.currentTarget.form?.requestSubmit();
        }}
      />
      <div className="flex min-h-10 flex-wrap items-center gap-2 px-2 pb-2">{children}</div>
    </div>
  );
}

export function SendButton({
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

/** `guided`: the tour has the keyboard, so leave the focus alone. */
export function TaskComposer({ guided = false }: { guided?: boolean }) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const { client } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [missingRepo, setMissingRepo] = useState(false);
  const draft = useDraft();
  const { text: prompt, setText: setPrompt, repo, clear } = draft;
  const repositories = repo ? [repo, ...(draft.contextRepos ?? [])] : [];
  const [attachment, setAttachment] = useState<ChatAttachment>();

  const retry = useRef<{ key: string; requestId: string } | null>(null);
  // On arrival, and when the tour hands the page over: its outline fades as this ring fades in.
  useEffect(() => {
    const input = textarea.current;
    if (guided || !input) return;
    input.focus({ preventScroll: true });
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }, [guided]);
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
  const unavailable =
    (conversation && !catalog.data?.conversationsAvailable) ||
    (!workspace && repositories.length > 1);
  const modes = conversation && catalog.data?.chatModes;
  const execute = catalog.data?.executionAvailable === true;
  const intent = general || (!execute && draft.intent === "edit") ? "ask" : (draft.intent ?? "ask");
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
  const choice = models && currentChoice(models, draft);
  const model = choice?.model;
  // Only the slider offers thinking levels; otherwise the deployment default applies.
  const effort = models && models.available.length > 2 ? choice?.effort : undefined;
  const create = useMutation({
    mutationFn: async (prompt: string) => {
      const { current, refs } = await resolveRepositories(client, repositories);
      if (
        conversation !== !!current.conversationsAvailable ||
        !!modes !== !!current.chatModes ||
        workspace !== !!current.chatWorkspace
      ) {
        queryClient.setQueryData(["catalog"], current);
        throw new Error("Chat settings changed. Review your message before sending.");
      }
      if (model && !current.taskModels?.available.includes(model)) {
        queryClient.setQueryData(["catalog"], current);
        throw new Error("That model is no longer available. Check the model and try again.");
      }
      const [primary, ...contextRepos] = refs;
      const input = { prompt, ...(model && { model }), ...(effort && { effort }) };
      if (!conversation) {
        if (!primary) throw new Error("Choose a repository before sending.");
        return client.createTask({ ...input, ...primary });
      }
      const chat = {
        ...input,
        ...primary,
        ...(contextRepos.length && { contextRepos }),
        ...(projectId && { projectId }),
        ...(modes && { turn: { intent, attachment } }),
      };
      const key = JSON.stringify(chat);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      return client.createConversation({ ...chat, requestId: retry.current.requestId });
    },
    onSuccess: async (task) => {
      clear();
      setAttachment(undefined);
      applyTaskChange(queryClient, { kind: "upsert", task });
      // Let the chat subscribe immediately, even if catalog refresh is slow.
      const refresh = queryClient.invalidateQueries({ queryKey: ["catalog"] });
      if (!conversation) await refresh;
      await navigate(`/tasks/${task.id}`);
    },
  });

  function selectRepositories(next: SelectedRepo[]) {
    setMissingRepo(false);
    if (repo && next[0]?.slug !== repo.slug) setAttachment(undefined);
    draft.setRepositories(next);
    create.reset();
    if (!workspace) textarea.current?.focus();
  }

  return (
    <form
      aria-label={conversation ? "Start a chat" : "Start a task"}
      className="grid min-w-0 grid-cols-1 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (create.isPending || catalog.isPending || !catalog.data || unavailable) return;
        if (submission.kind === "missing-repo") setMissingRepo(true);
        if (submission.kind === "ready") create.mutate(submission.prompt);
      }}
    >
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
      <ComposerBox
        conversation={conversation}
        ref={textarea}
        describedBy={missingRepo ? "repo-required" : undefined}
        value={prompt}
        disabled={create.isPending}
        onChange={(text) => {
          setPrompt(text, conversation);
          if (!text.trim()) setMissingRepo(false);
        }}
      >
        {modes && (
          <div className={workspace ? "min-w-0" : "min-w-0 basis-full"}>
            <ChatTurnControls
              compact={workspace}
              general={general}
              value={intent}
              onChange={(mode) => {
                draft.setIntent(mode);
                create.reset();
              }}
              execute={execute}
              edit={!readOnly && !!catalog.data?.editingAvailable}
              images={!!catalog.data?.imageModels?.includes(model ?? "")}
              attachment={attachment}
              onAttach={setAttachment}
              disabled={create.isPending}
            />
          </div>
        )}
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
              models={models}
              value={choice}
              disabled={create.isPending}
              onChange={(value) => {
                if (attachment?.kind === "screenshot") setAttachment(undefined);
                draft.setModel(value);
                create.reset();
              }}
            />
          )}
          <SendButton
            label={conversation ? "Send message" : "Start task"}
            busy={create.isPending}
            disabled={
              catalog.isPending || submission.kind !== "ready" || !catalog.data || unavailable
            }
          />
        </div>
      </ComposerBox>
      {workspace && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
          <ProjectPicker />
          <NewChatRepositories
            selected={repositories}
            disabled={create.isPending}
            onChange={selectRepositories}
          />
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
    </form>
  );
}
