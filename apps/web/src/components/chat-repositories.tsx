import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { TaskDetailDto } from "@af/core/api-contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon, FolderIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { repositoryLabel } from "@/components/repo-picker";
import { RepositorySearch } from "@/components/repository-search";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { MAX_CONTEXT_REPOS, selectedRef, type SelectedRepo } from "@/lib/drafts";
import { errorMessage } from "@/lib/format";
import { useRepoLabel } from "@/lib/repo-label";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

export async function resolveRepositories(client: AgentFactoryClient, selected: SelectedRepo[]) {
  // Discovery isn't a stable reference. Register only explicit selections, then
  // recheck saved names against a fresh catalog before creating or attaching.
  const additions = await Promise.all(
    selected.map(async (entry) => {
      if (entry.ref) return undefined;
      if (entry.provider === "github") return client.addGitHubRepo(entry.slug);
      await client.setGitLabRepo(entry.slug, true);
      return undefined;
    }),
  );
  const current = await client.catalog();
  const refs = selected.map((entry, i) => {
    const ref = additions[i] ?? selectedRef(entry, current);
    if (!ref) throw new Error(entry.slug + " is unavailable. Choose a repository again.");
    return ref;
  });
  return { current, refs };
}

export function RepositoryChoices({
  selected,
  onChange,
  disabled,
  multiple,
  invalid = false,
  fixed = false,
}: {
  selected: SelectedRepo[];
  onChange: (next: SelectedRepo[]) => void;
  disabled: boolean;
  multiple: boolean;
  invalid?: boolean;
  fixed?: boolean;
}) {
  const { client } = useSession();
  const label = useRepoLabel();
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    staleTime: 60000,
  });
  const primary = selected[0];
  return (
    <>
      {multiple &&
        selected.map((entry, i) => {
          const action = i
            ? "Remove source " + entry.slug
            : selected.length > 1
              ? "Clear all repositories"
              : "Clear repository";
          return (
            <span
              key={entry.slug}
              className="inline-flex min-w-0 max-w-full items-center gap-1 border bg-muted px-1.5 py-1 text-xs"
            >
              <span className="shrink-0 text-muted-foreground">{i ? "Read-only" : "Primary"}</span>
              <span className="truncate font-mono" title={entry.slug}>
                {repositoryLabel(entry, label)}
              </span>
              {(i > 0 || !fixed) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  title={action}
                  aria-label={action}
                  disabled={disabled}
                  onClick={() => onChange(!i ? [] : selected.filter((_, index) => index !== i))}
                >
                  <XIcon />
                </Button>
              )}
            </span>
          );
        })}
      {selected.length <= MAX_CONTEXT_REPOS && (
        <RepositorySearch
          chat
          inline={multiple}
          disabled={disabled}
          invalid={invalid}
          value={multiple ? null : (primary ?? null)}
          selected={multiple ? selected : []}
          onChange={({ slug, ref, provider }) =>
            onChange([...(multiple ? selected : []), { slug, ref, provider }])
          }
          catalog={catalog.data}
          catalogError={catalog.error}
          loading={catalog.isPending}
        />
      )}
      {!multiple && primary && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Clear repository"
          title="Clear repository"
          disabled={disabled}
          onClick={() => onChange([])}
        >
          <XIcon />
        </Button>
      )}
    </>
  );
}

type Scope = {
  id: string;
  repositories: NonNullable<NonNullable<TaskDetailDto["chat"]>["repositories"]>;
  version: number;
  disabled: boolean;
};

function RepositoryEditor({
  id,
  repositories,
  version,
  disabled,
  close,
}: Scope & { close: () => void }) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  // Capture the version when the picker opens. A concurrent tab must never be
  // overwritten by a stale selection, including over an SSE update.
  const [original] = useState(() => ({ version, repositories }));
  const [selected, setSelected] = useState<SelectedRepo[]>(() =>
    repositories.map(({ tla, repo, slug }) => ({ slug, ref: { tla, repo } })),
  );
  const save = useMutation({
    mutationFn: async () => {
      const { refs } = await resolveRepositories(client, selected);
      return client.setChatRepositories(id, { version: original.version, repositories: refs });
    },
    onSuccess: (task) => {
      applyTaskChange(queryClient, { kind: "upsert", task });
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      close();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409)
        void queryClient.invalidateQueries({ queryKey: ["tasks", "detail", id] });
    },
  });
  const stale = original.version !== version;
  const changed =
    selected.length !== original.repositories.length ||
    selected.some((item, i) => item.slug !== original.repositories[i]?.slug);
  return (
    <>
      <p className="text-muted-foreground">
        The primary repository stays attached and is the only target for edits. Add up to four
        read-only sources for context.
      </p>
      <div className="grid min-w-0 grid-cols-1 gap-2">
        <RepositoryChoices
          multiple
          selected={selected}
          onChange={(next) => {
            save.reset();
            setSelected(next);
          }}
          disabled={disabled || stale || save.isPending}
          fixed={original.repositories.length > 0}
        />
      </div>
      {(stale || save.error) && (
        <p role="alert" className="text-destructive">
          {stale
            ? "This chat changed. Reopen the picker to review the latest repositories."
            : errorMessage(save.error)}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="outline" onClick={close} disabled={save.isPending}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={disabled || stale || !changed || !selected.length || save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending ? "Saving…" : "Save repositories"}
        </Button>
      </div>
    </>
  );
}

function RepositoryButton({ count, disabled }: { count: number; disabled: boolean }) {
  return (
    <PopoverTrigger asChild>
      <Button
        type="button"
        disabled={disabled}
        size="sm"
        variant="ghost"
        className="min-w-0 max-w-full shrink font-normal text-muted-foreground"
      >
        <FolderIcon />
        <span className="truncate">
          {!count
            ? "Add repositories"
            : count === 1
              ? "1 included repository"
              : count + " included repositories"}
        </span>
        <ChevronDownIcon className="size-3" />
      </Button>
    </PopoverTrigger>
  );
}

const contentStyle =
  "max-h-(--radix-popover-content-available-height) w-[min(26rem,var(--radix-popover-content-available-width))] overflow-auto";

export function NewChatRepositories({
  selected,
  onChange,
  disabled,
}: {
  selected: SelectedRepo[];
  onChange: (next: SelectedRepo[]) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <RepositoryButton count={selected.length} disabled={disabled} />
      <PopoverContent
        align="start"
        collisionPadding={12}
        className={contentStyle}
        aria-label="Included repositories"
      >
        <p className="text-muted-foreground">
          The first repository is the working copy for edits. Add up to four read-only sources.
        </p>
        <div className="grid min-w-0 grid-cols-1 gap-2">
          <RepositoryChoices selected={selected} onChange={onChange} disabled={disabled} multiple />
        </div>
        <Button type="button" size="sm" className="self-end" onClick={() => setOpen(false)}>
          Done
        </Button>
      </PopoverContent>
    </Popover>
  );
}

export function ChatRepositories(props: Scope) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <RepositoryButton count={props.repositories.length} disabled={props.disabled} />
      <PopoverContent
        align="start"
        collisionPadding={12}
        className={contentStyle}
        aria-label="Chat repositories"
      >
        <RepositoryEditor {...props} close={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
