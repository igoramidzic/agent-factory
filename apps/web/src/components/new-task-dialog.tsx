import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderIcon, PlusIcon } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { groupRepos, RepoPicker, type RepoChoice } from "@/components/repo-picker";
import { useGitLab } from "@/hooks/use-gitlab";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

const MOD_KEY = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "") ? "⌘" : "Ctrl";

export function NewTaskDialog() {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [repo, setRepo] = useState<RepoChoice | null>(null);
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
  const recent = useQuery({
    queryKey: ["tasks", "recent-repos"],
    queryFn: () => client.listTasks({ limit: 50 }),
    enabled: open,
    staleTime: 60_000,
  });
  const gitlab = useGitLab(search, open);

  const groups = useMemo(
    () =>
      groupRepos({
        tasks: recent.data?.tasks ?? [],
        catalog: catalog.data,
        gitlab: gitlab.data,
        search: typed,
      }),
    [recent.data, catalog.data, gitlab.data, typed],
  );

  const create = useMutation({
    mutationFn: async () => {
      let ref = repo?.ref;
      if (repo && !ref && repo.slug) {
        // A GitLab project the factory has not been given yet: give it, then find
        // the name the catalog gave it.
        await client.setGitLabRepo(repo.slug, true);
        const updated = await client.catalog();
        const slug = repo.slug.toLowerCase();
        for (const tla of updated.tlas) {
          const found = tla.repos.find((entry) => entry.slug.toLowerCase() === slug);
          if (found) ref = { tla: tla.key, repo: found.name };
        }
        if (!ref) throw new Error(`${repo.slug} could not be added.`);
      }
      return client.createTask({ prompt, ...(ref ?? {}) });
    },
    onSuccess: async (task) => {
      setOpen(false);
      setPrompt("");
      setRepo(null);
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["catalog"] });
      await navigate(`/tasks/${task.id}`);
    },
  });

  const ready = prompt.trim() !== "" && !create.isPending;
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (ready) create.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon data-icon="inline-start" />
          <span className="hidden sm:inline">New task</span>
          <span className="sm:hidden">New</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>New task</DialogTitle>
            <DialogDescription>
              Describe the change. The agents open a merge request.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            aria-label="What should change"
            autoFocus
            rows={5}
            placeholder="Add rate limiting to the shop API's login endpoint"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
            }}
          />
          <div className="grid gap-2">
            <Label htmlFor="repo">Repository</Label>
            <RepoPicker
              id="repo"
              value={repo}
              onChange={setRepo}
              groups={groups}
              search={typed}
              onSearch={setTyped}
              loading={gitlab.isFetching || catalog.isPending}
              problem={gitlab.data?.problem ?? null}
            />
          </div>
          {create.error && (
            <Alert variant="destructive">
              <AlertDescription>{errorMessage(create.error)}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="submit" disabled={!ready}>
              {create.isPending && <LoaderIcon className="animate-spin" />}
              Start
              <KbdGroup className="hidden sm:inline-flex">
                <Kbd className="bg-primary-foreground/15 text-primary-foreground">{MOD_KEY}</Kbd>
                <Kbd className="bg-primary-foreground/15 text-primary-foreground">↵</Kbd>
              </KbdGroup>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
