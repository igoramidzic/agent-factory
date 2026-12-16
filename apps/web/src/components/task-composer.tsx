import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpIcon, LoaderIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { groupRepos, RepoPicker } from "@/components/repo-picker";
import { useDraft } from "@/hooks/use-draft";
import { useRecentTasks } from "@/hooks/use-tasks";
import { gitlabUnavailable, useGitLab } from "@/hooks/use-gitlab";
import { prepareTask, selectedRef, type SelectedRepo } from "@/lib/drafts";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

export function TaskComposer() {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const { client } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [missingRepo, setMissingRepo] = useState(false);
  const draft = useDraft();
  const { text: prompt, setText: setPrompt, repo, setRepo, clear } = draft;
  const submission = prepareTask(draft);
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    enabled: open,
    staleTime: 60_000,
  });
  const recent = useRecentTasks();
  const gitlab = useGitLab(search, open);
  const searching = search !== typed.trim() || gitlab.isPlaceholderData;
  const problem = catalog.error ?? (gitlabUnavailable(gitlab.error) ? null : gitlab.error);

  const groups = useMemo(
    () =>
      groupRepos({
        tasks: recent.data ?? [],
        catalog: catalog.data,
        gitlab: searching ? undefined : gitlab.data,
        search: typed,
      }),
    [recent.data, catalog.data, gitlab.data, searching, typed],
  );

  const create = useMutation({
    mutationFn: async ({ prompt, repo }: { prompt: string; repo: SelectedRepo }) => {
      if (!repo.ref) await client.setGitLabRepo(repo.slug, true);
      const ref = selectedRef(repo, await client.catalog());
      if (!ref) throw new Error(`${repo.slug} is unavailable. Choose a repository again.`);
      return client.createTask({ prompt, ...ref });
    },
    onSuccess: async (task) => {
      clear();
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["catalog"] });
      await navigate(`/tasks/${task.id}`);
    },
  });

  return (
    <form
      aria-label="Start a task"
      className="grid min-w-0 grid-cols-1 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (create.isPending) return;
        if (submission.kind === "missing-repo") setMissingRepo(true);
        if (submission.kind === "ready") create.mutate(submission);
      }}
    >
      <div className="border bg-card text-card-foreground shadow-xs focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/50">
        <Textarea
          ref={textarea}
          aria-label="Describe a task"
          aria-describedby={missingRepo ? "repo-required" : undefined}
          autoFocus
          rows={2}
          maxLength={20000}
          placeholder="What would you like to change?"
          value={prompt}
          disabled={create.isPending}
          className="max-h-64 resize-none border-0 px-3 py-3 text-sm focus-visible:ring-0 md:text-sm dark:bg-transparent"
          onChange={(event) => {
            setPrompt(event.target.value);
            if (!event.target.value.trim()) setMissingRepo(false);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!event.repeat) event.currentTarget.form?.requestSubmit();
          }}
        />
        <div className="flex items-center gap-2 px-2 pb-2">
          <RepoPicker
            open={open}
            onOpenChange={setOpen}
            disabled={create.isPending}
            invalid={missingRepo}
            value={repo}
            onChange={(choice) => {
              setMissingRepo(false);
              setRepo({ slug: choice.slug, ref: choice.ref });
              create.reset();
              textarea.current?.focus();
            }}
            groups={groups}
            search={typed}
            onSearch={setTyped}
            loading={searching || gitlab.isFetching || catalog.isPending}
            problem={problem ? errorMessage(problem) : (gitlab.data?.problem ?? null)}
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
          <span className="ml-auto hidden shrink-0 text-xs text-muted-foreground sm:inline">
            Enter to send · Shift+Enter for a new line
          </span>
          <Button
            type="submit"
            size="icon"
            aria-label="Start task"
            title="Start task"
            className="ml-auto sm:ml-0"
            disabled={create.isPending || submission.kind !== "ready"}
          >
            {create.isPending ? <LoaderIcon className="animate-spin" /> : <ArrowUpIcon />}
          </Button>
        </div>
      </div>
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
