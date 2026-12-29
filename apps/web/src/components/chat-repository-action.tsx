import {
  conversationEventSchema,
  type DiscoveryRepository,
  type EventDto,
} from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { GitBranchIcon, LoaderIcon } from "lucide-react";
import { useState } from "react";
import { chatPickerContentClass, resolveRepositories } from "@/components/chat-repositories";
import { RepositorySearch } from "@/components/repository-search";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import type { SelectedRepo } from "@/lib/drafts";
import { taskTarget } from "@/lib/format";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

interface Target {
  repo: SelectedRepo;
  discovery?: DiscoveryRepository;
  /** The agent proposed this for a requested change, so attaching also starts the work. */
  start?: boolean;
}

/** Bind once, then use the server's updated scope for any confirmed follow-up. */
export function useAttachRepository(id: string) {
  const { client } = useSession();
  const cache = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async ({
      repo,
      version,
      turn,
      discovery,
      start,
    }: Target & { version: number; turn: number }) => {
      const { current, refs } = await resolveRepositories(client, [repo]);
      cache.setQueryData(["catalog"], current);
      if (!current.chatWorkspace || !current.conversationsAvailable)
        throw new Error("This server no longer supports adding a repository in chat.");
      const task = await client.setChatRepositories(id, {
        version,
        repositories: refs,
        ...(discovery && {
          expected: {
            provider: discovery.provider,
            slug: discovery.slug,
            sha: discovery.sha,
            turn,
          },
        }),
      });
      applyTaskChange(cache, { kind: "upsert", task });
      const scopeVersion = task.chat?.scopeVersion;
      if (scopeVersion !== version + 1 || task.turns !== turn || (start && !task.chat?.edit))
        throw new Error("Repository attached. Review this chat before requesting changes.");
      if (!start) return task;
      // The original request is already in the chat. Point at it instead of repeating it.
      const updated = await client.sendMessage(id, {
        requestId: crypto.randomUUID(),
        scopeVersion,
        text: "Go ahead and implement my request in " + targetName(repo) + ".",
        turn: { intent: "edit" },
      });
      applyTaskChange(cache, { kind: "upsert", task: updated });
      return updated;
    },
    // A lost response or another tab may have changed the target. Never retry the message.
    onError: () => cache.invalidateQueries({ queryKey: ["tasks", "detail", id] }),
  });
}

function Search({ choose }: { choose: (repo: SelectedRepo) => void }) {
  const catalog = useWorkspaceCatalog(true);
  return (
    <RepositorySearch
      inline
      chat
      disabled={false}
      catalog={catalog.data}
      catalogError={catalog.error}
      loading={catalog.isPending}
      value={null}
      onChange={choose}
    />
  );
}

function targetName({ slug, ref }: SelectedRepo) {
  return taskTarget({ repoSlug: slug, tla: ref?.tla ?? null, repo: ref?.repo ?? null }) ?? slug;
}

/** Undefined unless the agent's reply says the request needs a working repository. */
function suggestedTargets(
  event: EventDto | undefined,
  turn: number,
  /** Without push access, a chat can work in what is saved already and in any GitLab project. */
  readOnlyChats: boolean,
) {
  const result = conversationEventSchema.safeParse(event).data;
  if (result?.type !== "task.completed" || result.payload.turn !== turn) return;
  const { workIn, continueRequest, chooseRepository, citations } = result.payload;
  if (!workIn && !chooseRepository) return;
  const choices = new Map<string, Target>();
  function add(discovery: DiscoveryRepository, start = false) {
    const { provider, slug, ref, readOnly } = discovery;
    const key = provider + "/" + slug;
    const works = !readOnly || !!ref || (provider === "gitlab" && readOnlyChats);
    if (choices.has(key) || !works || (provider === "git" && !ref)) return;
    choices.set(key, {
      repo: { slug, ref, ...(provider === "github" && { provider }) },
      discovery,
      start,
    });
  }
  if (workIn) add(workIn, !!continueRequest);
  for (const { discovery, sha } of citations ?? []) {
    if (discovery) add({ ...discovery, sha });
  }
  return [...choices.values()];
}

export function ChatRepositoryAction({
  event,
  version,
  turn,
  disabled,
  attach,
}: {
  event: EventDto | undefined;
  version: number;
  turn: number;
  disabled: boolean;
  attach: ReturnType<typeof useAttachRepository>;
}) {
  const [open, setOpen] = useState(false);
  const [selected, select] = useState<SelectedRepo>();
  const { data: catalog } = useWorkspaceCatalog(true);
  const suggested = suggestedTargets(event, turn, !!catalog?.readOnlyChats);
  if (!suggested) return null;
  const choices: Target[] = selected ? [{ repo: selected }] : suggested;
  const busy = disabled || attach.isPending;
  return (
    <div className="grid min-w-0 gap-2 text-xs">
      <div className="flex min-w-0 flex-wrap items-stretch gap-2">
        {choices.map((target) => (
          <Button
            key={target.discovery?.provider + "/" + target.repo.slug}
            size="sm"
            variant={target.start || selected ? "default" : "outline"}
            className="h-auto max-w-full py-1.5 text-left whitespace-normal"
            disabled={busy}
            onClick={() => attach.mutate({ ...target, turn, version })}
          >
            <GitBranchIcon />
            <span className="wrap-anywhere">
              Work in {targetName(target.repo)}
              {choices.some(
                (other) => other !== target && targetName(other.repo) === targetName(target.repo),
              ) && " (" + target.discovery?.provider + ")"}
              {target.start && " and continue"}
            </span>
          </Button>
        ))}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-auto py-1.5"
              disabled={busy}
            >
              {attach.isPending ? <LoaderIcon className="animate-spin" /> : <GitBranchIcon />}
              Choose repository
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" collisionPadding={12} className={chatPickerContentClass}>
            <Search
              choose={(repo) => {
                select(repo);
                attach.reset();
                setOpen(false);
              }}
            />
          </PopoverContent>
        </Popover>
      </div>
      {choices.length > 0 && (
        <p className="text-muted-foreground">The working repository stays fixed for this chat.</p>
      )}
    </div>
  );
}
