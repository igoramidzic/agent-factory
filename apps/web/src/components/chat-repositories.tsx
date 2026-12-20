import type { AgentFactoryClient } from "@af/client/browser";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, FolderIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { repositoryLabel } from "@/components/repo-picker";
import { RepositorySearch } from "@/components/repository-search";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { MAX_CONTEXT_REPOS, selectedRef, type SelectedRepo } from "@/lib/drafts";
import { useRepoLabel } from "@/lib/repo-label";
import { useSession } from "@/lib/session";

export async function resolveRepositories(client: AgentFactoryClient, selected: SelectedRepo[]) {
  // Discovery isn't a stable reference. Register only explicit selections, then
  // recheck saved names against a fresh catalog before starting the chat.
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
}: {
  selected: SelectedRepo[];
  onChange: (next: SelectedRepo[]) => void;
  disabled: boolean;
  multiple: boolean;
  invalid?: boolean;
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

function RepositoryButton({ count, disabled }: { count: number; disabled: boolean }) {
  return (
    <PopoverTrigger asChild>
      <Button
        type="button"
        disabled={disabled}
        size="sm"
        variant="ghost"
        className="min-w-0 max-w-full font-normal text-foreground"
      >
        <FolderIcon className="size-3.5" />
        <span className="truncate">
          {!count
            ? "Add repositories"
            : count === 1
              ? "1 included repository"
              : count + " included repositories"}
        </span>
        <ChevronDownIcon className="size-3 text-muted-foreground" />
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
