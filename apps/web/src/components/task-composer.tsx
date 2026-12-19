import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpIcon, LoaderIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { useNavigate } from "react-router";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ModelPicker } from "@/components/model-picker";
import { groupRepos, RepoPicker } from "@/components/repo-picker";
import { useDraft } from "@/hooks/use-draft";
import { useRecentTasks } from "@/hooks/use-tasks";
import { gitlabUnavailable, useGitLab } from "@/hooks/use-gitlab";
import { prepareTask, selectedRef, type SelectedRepo } from "@/lib/drafts";
import { errorMessage } from "@/lib/format";
import { currentChoice, type Effort } from "@/lib/models";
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
        aria-label="Describe a task"
        aria-describedby={describedBy}
        autoFocus={autoFocus}
        rows={2}
        maxLength={20000}
        placeholder={
          conversation ? "What would you like to ask?" : "What would you like to change?"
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
  const [open, setOpen] = useState(false);
  const [missingRepo, setMissingRepo] = useState(false);
  const draft = useDraft();
  const { text: prompt, setText: setPrompt, repo, setRepo, clear } = draft;
  const submission = prepareTask(draft);

  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const [typed, setTyped] = useState("");
  // On arrival, and when the tour hands the page over: its outline fades as this ring fades in.
  useEffect(() => {
    const input = textarea.current;
    if (guided || !input) return;
    input.focus({ preventScroll: true });
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }, [guided]);
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    staleTime: 60_000,
  });
  const conversation = draft.conversation ?? catalog.data?.editingAvailable === true;
  const readOnly =
    repo &&
    catalog.data?.tlas.some(
      (tla) =>
        (!repo.ref || tla.key === repo.ref.tla) &&
        tla.repos.some(
          (r) => r.readOnly && r.slug === repo.slug && (!repo.ref || r.name === repo.ref.repo),
        ),
    );
  const github = useQuery({
    queryKey: ["github"],
    queryFn: () => client.githubStatus(),
    enabled: open && catalog.data?.githubAvailable === true,
    staleTime: 60000,
    retry: false,
  });
  const models = catalog.data?.taskModels;
  const choice = models && currentChoice(models, draft);
  const model = choice?.model;
  // Only the slider offers thinking levels; otherwise the deployment default applies.
  const effort = models && models.available.length > 2 ? choice?.effort : undefined;
  const recent = useRecentTasks();
  const gitlab = useGitLab(search);
  const searching = search !== typed.trim() || gitlab.isPlaceholderData;
  const problem = catalog.error ?? (gitlabUnavailable(gitlab.error) ? null : gitlab.error);

  const groups = useMemo(
    () =>
      groupRepos({
        tasks: recent ?? [],
        catalog: catalog.data,
        github: github.data,
        gitlab: searching ? undefined : gitlab.data,
        search: typed,
      }),
    [recent, catalog.data, github.data, gitlab.data, searching, typed],
  );

  const create = useMutation({
    mutationFn: async ({
      prompt,
      repo,
      model,
      effort,
    }: {
      prompt: string;
      repo: SelectedRepo;
      model: string | undefined;
      effort: Effort | undefined;
    }) => {
      const submit = (input: Parameters<typeof client.createTask>[0]) => {
        if (!conversation) return client.createTask(input);
        const key = JSON.stringify(input);
        if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
        return client.createConversation({ ...input, requestId: retry.current.requestId });
      };
      if (!repo.ref && repo.provider === "github") {
        const ref = await client.addGitHubRepo(repo.slug);
        return submit({
          prompt,
          ...ref,
          ...(model && { model }),
          ...(effort && { effort }),
        });
      }
      if (!repo.ref) await client.setGitLabRepo(repo.slug, true);
      const current = await client.catalog();
      if (model && !current.taskModels?.available.includes(model)) {
        queryClient.setQueryData(["catalog"], current);
        throw new Error("That model is no longer available. Check the model and try again.");
      }
      const ref = selectedRef(repo, current);
      if (!ref) throw new Error(`${repo.slug} is unavailable. Choose a repository again.`);
      return submit({
        prompt,
        ...ref,
        ...(model && { model }),
        ...(effort && { effort }),
      });
    },
    onSuccess: async (task) => {
      clear();
      applyTaskChange(queryClient, { kind: "upsert", task });
      // Let the chat subscribe immediately, even if catalog refresh is slow.
      const refresh = queryClient.invalidateQueries({ queryKey: ["catalog"] });
      if (!conversation) await refresh;
      await navigate(`/tasks/${task.id}`);
    },
  });

  return (
    <form
      aria-label="Start a task"
      className="grid min-w-0 grid-cols-1 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (
          create.isPending ||
          catalog.isPending ||
          (conversation && !catalog.data?.conversationsAvailable)
        )
          return;
        if (submission.kind === "missing-repo") setMissingRepo(true);
        if (submission.kind === "ready") create.mutate({ ...submission, model, effort });
      }}
    >
      {(catalog.data?.conversationsAvailable || conversation) && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <div role="group" aria-label="Work mode" className="inline-flex gap-0.5 bg-muted p-0.5">
            {[true, false].map((chat) => (
              <Button
                key={String(chat)}
                type="button"
                size="sm"
                variant={conversation === chat ? "outline" : "ghost"}
                aria-pressed={conversation === chat}
                disabled={create.isPending}
                onClick={() => {
                  draft.setConversation(chat);
                  create.reset();
                  textarea.current?.focus();
                }}
              >
                {chat ? "Private chat" : "Background task"}
              </Button>
            ))}
          </div>
          {conversation && (
            <span>
              {!catalog.isPending && !catalog.data?.conversationsAvailable
                ? "Private chat is unavailable."
                : catalog.data?.editingAvailable
                  ? readOnly
                    ? "Read-only repository. You can ask questions and run isolated checks."
                    : "Ask about code, edit privately and run checks. Nothing is published."
                  : catalog.data?.executionAvailable
                    ? "Ask about code or run checks in an isolated box. Changes are temporary."
                    : "Ask about committed code. No commands or changes."}
            </span>
          )}
        </div>
      )}
      {!conversation && catalog.data?.editingAvailable && (
        <p className="text-xs text-muted-foreground">
          Background tasks can publish changes according to repository settings.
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
        <div
          className={
            models ? "flex min-w-0 items-center gap-1 max-sm:basis-full sm:max-w-[55%]" : "contents"
          }
        >
          <RepoPicker
            open={open}
            onOpenChange={setOpen}
            disabled={create.isPending}
            invalid={missingRepo}
            value={repo}
            onChange={(choice) => {
              setMissingRepo(false);
              setRepo({ slug: choice.slug, ref: choice.ref, provider: choice.provider });
              create.reset();
              textarea.current?.focus();
            }}
            groups={groups}
            search={typed}
            onSearch={setTyped}
            githubAccount={github.data?.login}
            loading={github.isFetching || searching || gitlab.isFetching || catalog.isPending}
            problem={
              problem
                ? errorMessage(problem)
                : github.error
                  ? errorMessage(github.error)
                  : (gitlab.data?.problem ?? null)
            }
          />
          {repo && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Clear repository"
              title="Clear repository"
              disabled={create.isPending}
              onClick={() => {
                setRepo(null);
                create.reset();
                textarea.current?.focus();
              }}
            >
              <XIcon />
            </Button>
          )}
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-1">
          {models && choice && (
            <ModelPicker
              models={models}
              value={choice}
              disabled={create.isPending}
              onChange={(value) => {
                draft.setModel(value);
                create.reset();
              }}
            />
          )}
          <SendButton
            label={conversation ? "Start private chat" : "Start task"}
            busy={create.isPending}
            disabled={
              catalog.isPending ||
              submission.kind !== "ready" ||
              (conversation && !catalog.data?.conversationsAvailable)
            }
          />
        </div>
      </ComposerBox>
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
