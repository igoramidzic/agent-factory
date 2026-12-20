import type { AgentFactoryClient } from "@af/client/browser";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, FolderIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { RepositorySearch } from "@/components/repository-search";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { MAX_CONTEXT_REPOS, selectedRef, type SelectedRepo } from "@/lib/drafts";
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
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    staleTime: 60000,
  });
  const primary = selected[0];
  return (
    <>
      <RepositorySearch
        chat
        inline={multiple}
        disabled={disabled}
        invalid={invalid}
        value={multiple ? null : (primary ?? null)}
        selected={multiple ? selected : []}
        full={multiple && selected.length > MAX_CONTEXT_REPOS}
        onChange={({ slug, ref, provider }) =>
          onChange([...(multiple ? selected : []), { slug, ref, provider }])
        }
        // Read-only sources are never promoted: taking out the primary clears them all.
        onRemove={(index) => onChange(index ? selected.filter((_, i) => i !== index) : [])}
        catalog={catalog.data}
        catalogError={catalog.error}
        loading={catalog.isPending}
      />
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
  "flex max-h-(--radix-popover-content-available-height) w-[min(28rem,var(--radix-popover-content-available-width))] flex-col gap-0 overflow-hidden p-0";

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
        <RepositoryChoices selected={selected} onChange={onChange} disabled={disabled} multiple />
        <div className="flex items-center gap-2 border-t p-2">
          <p className="min-w-0 flex-1 text-[0.6875rem] text-muted-foreground">
            The first is the working copy for edits. Add up to four read-only sources.
          </p>
          {selected.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Clear all repositories"
              disabled={disabled}
              onClick={() => onChange([])}
            >
              Clear
            </Button>
          )}
          <Button type="button" size="sm" onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
