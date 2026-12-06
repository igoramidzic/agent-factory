import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderIcon, PlusIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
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
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

const ANY_REPO = "any";

export function NewTaskDialog() {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [repo, setRepo] = useState(ANY_REPO);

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

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (prompt.trim() !== "") create.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon /> New task
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>New task</DialogTitle>
            <DialogDescription>
              Say what should change. The agents find the repository, make the change, check it and
              open a pull request.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="prompt">Task</Label>
            <Textarea
              id="prompt"
              autoFocus
              rows={6}
              placeholder="Add rate limiting to the login endpoint of the shop API"
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="repo">Repository</Label>
            <Select value={repo} onValueChange={setRepo}>
              <SelectTrigger id="repo" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY_REPO}>Let the agents work it out</SelectItem>
                {catalog.data?.tlas.map((tla) => (
                  <SelectGroup key={tla.key}>
                    <SelectLabel>
                      {tla.key} · {tla.name}
                    </SelectLabel>
                    {tla.repos.map((entry) => (
                      <SelectItem key={entry.slug} value={`${tla.key}/${entry.name}`}>
                        {entry.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          </div>
          {create.error && (
            <Alert variant="destructive">
              <AlertDescription>{errorMessage(create.error)}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="submit" disabled={create.isPending || prompt.trim() === ""}>
              {create.isPending && <LoaderIcon className="animate-spin" />}
              Start task
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
