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
import type { SelectedRepo } from "@/lib/drafts";
import { repoLabel } from "@/lib/projects";

interface Selection {
  catalog: CatalogResponse;
  choices: SelectedRepo[];
  change: (next: SelectedRepo[]) => void;
}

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

export function ProjectRepositories({
  catalog,
  choices,
  change,
  disabled,
}: Selection & { disabled: boolean }) {
  const [managing, manage] = useState(false);
  const missing = choices.some((repo) => !repo.slug);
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
          <ul>
            {choices.map((repo, i) => {
              const name = repoLabel(repo);
              const Icon = repositoryIcon(provider(repo), repo.slug);
              return (
                <li key={name + i} className="flex min-w-0 items-center gap-3 py-1">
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
                    onClick={() => change(choices.filter((_, j) => j !== i))}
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
              onSave={change}
              onClose={() => manage(false)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
