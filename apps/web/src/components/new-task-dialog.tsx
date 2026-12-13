import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderIcon, PlusIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useGitLabAvailable } from "@/hooks/use-gitlab";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

const ANY_REPO = "any";
const MOD_KEY = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "") ? "⌘" : "Ctrl";

export function NewTaskDialog() {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [repo, setRepo] = useState(ANY_REPO);
  const manageable = useGitLabAvailable();

  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    enabled: open,
    staleTime: 60_000,
  });

  const create = useMutation({
    mutationFn: () => {
      const [tla, name] = repo === ANY_REPO ? [] : repo.split("/", 2);
      return client.createTask({ prompt, ...(tla && name ? { tla, repo: name } : {}) });
    },
    onSuccess: async (task) => {
      setOpen(false);
      setPrompt("");
      setRepo(ANY_REPO);
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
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
              Describe the change. The agents open a pull request.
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
            <Select value={repo} onValueChange={setRepo}>
              <SelectTrigger id="repo" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY_REPO}>Auto-detect</SelectItem>
                {catalog.data?.tlas
                  .filter((tla) => tla.repos.length > 0)
                  .map((tla) => (
                    <SelectGroup key={tla.key}>
                      <SelectLabel>{tla.name}</SelectLabel>
                      {tla.repos.map((entry) => (
                        <SelectItem key={entry.slug} value={`${tla.key}/${entry.name}`}>
                          {entry.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
              </SelectContent>
            </Select>
            {manageable && (
              <p className="text-xs text-muted-foreground">
                Not in the list?{" "}
                <Link
                  to="/repositories"
                  className="underline underline-offset-2"
                  onClick={() => setOpen(false)}
                >
                  Add it from GitLab
                </Link>
              </p>
            )}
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
