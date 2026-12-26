import type { CatalogResponse } from "@af/core/api-contract";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";
import {
  OwnerSelect,
  RepositoryChecklist,
  useRepositoryChecklist,
} from "@/components/repository-checklist";
import { repositoryIcon } from "@/components/repository-link";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { SelectedRepo } from "@/lib/drafts";
import { repoLabel } from "@/lib/projects";

interface Selection {
  catalog: CatalogResponse;
  choices: SelectedRepo[];
  change: (next: SelectedRepo[]) => void;
}

/** The choices can be made anew while a copy of them is edited, so the objects may differ. */
const sameRepository = (a: SelectedRepo, b: SelectedRepo) =>
  a.ref && b.ref ? a.ref.tla === b.ref.tla && a.ref.repo === b.ref.repo : a.slug === b.slug;

/** Edits a copy of the selection, which replaces the project's only on Save. */
function ManageRepositories({
  catalog,
  initial,
  onSave,
  onClose,
}: {
  catalog: CatalogResponse;
  initial: SelectedRepo[];
  onSave: (next: SelectedRepo[]) => void;
  onClose: () => void;
}) {
  const [choices, change] = useState(initial);
  const [team, setTeam] = useState("*");
  const checklist = useRepositoryChecklist({ catalog, choices, change });
  return (
    <>
      <DialogHeader>
        <DialogTitle>Manage repositories</DialogTitle>
        <DialogDescription>
          Choose up to {checklist.limit} repositories for this project.
        </DialogDescription>
      </DialogHeader>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span>Account</span>
        <OwnerSelect
          checklist={checklist}
          team={team}
          setTeam={setTeam}
          busy={false}
          className="px-0"
        />
      </div>
      <RepositoryChecklist checklist={checklist} team={team} busy={false} />
      <DialogFooter className="flex-row items-center gap-1.5">
        <span className="mr-auto text-muted-foreground" aria-live="polite">
          {choices.length
            ? choices.length + " of " + checklist.limit + " selected"
            : "None selected"}
        </span>
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          onClick={() => {
            onSave(choices);
            onClose();
          }}
        >
          Save
        </Button>
      </DialogFooter>
    </>
  );
}

/** Which of the repositories new chats work in. Nothing to pick while there is only one. */
export function DefaultRepository({
  choices,
  target,
  setTarget,
  disabled,
}: Pick<Selection, "choices"> & {
  target: number;
  setTarget: (index: number) => void;
  disabled: boolean;
}) {
  const selected = choices[target];
  if (choices.length < 2 && selected) return null;
  return (
    <div className="grid min-w-0 grid-cols-1 content-start gap-1.5">
      <span>Default repository</span>
      <Select
        value={selected ? String(target) : ""}
        onValueChange={(value) => setTarget(Number(value))}
        disabled={disabled}
      >
        <SelectTrigger aria-label="Default repository" className="w-full min-w-0">
          <SelectValue placeholder="Choose one">
            {selected && <span className="truncate">{repoLabel(selected)}</span>}
          </SelectValue>
        </SelectTrigger>
        <SelectContent position="popper" className="min-w-(--radix-select-trigger-width)">
          {choices.map((repo, i) => (
            <SelectItem key={repoLabel(repo) + i} value={String(i)} disabled={!repo.slug}>
              <span className="min-w-0 wrap-anywhere">{repoLabel(repo)}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">Where new chats make changes</p>
    </div>
  );
}

export function ProjectRepositories({
  catalog,
  choices,
  change,
  target,
  setTarget,
  disabled,
}: Selection & {
  target: number;
  setTarget: (index: number) => void;
  disabled: boolean;
}) {
  const [managing, manage] = useState(false);
  const missing = choices.some((repo) => !repo.slug);
  const selected = choices[target];
  function update(next: SelectedRepo[]) {
    // Removing the working repository must never silently promote a read-only source.
    setTarget(
      choices.length ? next.findIndex((repo) => !!selected && sameRepository(repo, selected)) : 0,
    );
    change(next);
  }
  const provider = (repo: SelectedRepo) =>
    catalog.tlas.find((t) => t.key === repo.ref?.tla)?.repos.find((r) => r.name === repo.ref?.repo)
      ?.scmProvider ?? repo.provider;
  return (
    <>
      <section aria-label="Repositories" className="grid min-w-0 grid-cols-1 gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium">Repositories</h3>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled}
            onClick={() => manage(true)}
          >
            Manage
          </Button>
        </div>
        {choices.length ? (
          <ul className="divide-y border">
            {choices.map((repo, i) => {
              const name = repoLabel(repo);
              const Icon = repositoryIcon(provider(repo), repo.slug);
              return (
                <li key={name + i} className="flex min-w-0 items-center gap-3 py-1 pr-1.5 pl-3">
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate" title={name}>
                      {name}
                    </span>
                    {!repo.slug && (
                      <span className="text-xs text-destructive">
                        Unavailable. Remove it to save.
                      </span>
                    )}
                  </span>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={"Remove " + name}
                    disabled={disabled}
                    className="text-muted-foreground"
                    onClick={() => update(choices.filter((_, j) => j !== i))}
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="border border-dashed p-3 text-center text-muted-foreground">
            None. A chat can still find one when it needs it.
          </p>
        )}
        {missing && (
          <p role="status" className="text-xs text-destructive">
            Remove unavailable entries
          </p>
        )}
      </section>
      <Dialog open={managing} onOpenChange={manage}>
        <DialogContent className="sm:max-w-md">
          {managing && (
            <ManageRepositories
              catalog={catalog}
              initial={choices}
              onSave={update}
              onClose={() => manage(false)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
