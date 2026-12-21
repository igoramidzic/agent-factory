import type { CatalogResponse, WorkspaceEnvironment } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  EllipsisIcon,
  LoaderIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";
import { useRef, useState } from "react";
import { EnvironmentManager } from "@/components/environments";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { environmentsKey, useEnvironmentList } from "@/hooks/use-environments";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { repoRefLabel } from "@/lib/environments";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

type List = ReturnType<typeof useEnvironmentList>;

function matches(environment: WorkspaceEnvironment, needle: string) {
  return (
    environment.name.toLowerCase().includes(needle) ||
    environment.repositories.some((ref) => repoRefLabel(ref).toLowerCase().includes(needle))
  );
}

function DeleteEnvironment({
  environment,
  onClose,
}: {
  environment: WorkspaceEnvironment;
  onClose: () => void;
}) {
  const { client, user } = useSession();
  const cache = useQueryClient();
  const remove = useMutation({
    mutationFn: () => client.deleteEnvironment(environment.id, environment.version),
    onSuccess: () => {
      const queryKey = environmentsKey(user.id);
      cache.setQueryData<WorkspaceEnvironment[]>(queryKey, (prev = []) =>
        prev.filter((entry) => entry.id !== environment.id),
      );
      void cache.invalidateQueries({ queryKey });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={!remove.isPending}>
        <DialogHeader className="pr-6">
          <DialogTitle>Delete environment?</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            Remove <strong>{environment.name}</strong> from your saved setups? Existing chats and
            their changes will stay available.
          </DialogDescription>
        </DialogHeader>
        {remove.error && (
          <p role="alert" className="text-sm wrap-anywhere text-destructive">
            {errorMessage(remove.error)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={remove.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            {remove.isPending && <LoaderIcon className="animate-spin" />}
            Delete environment
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EnvironmentRow({
  environment,
  catalog,
  list,
}: {
  environment: WorkspaceEnvironment;
  catalog: CatalogResponse | undefined;
  list: List;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const close = () => setDialog(null);
  return (
    <li className="flex min-w-0 items-center gap-4 py-4">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="font-medium wrap-anywhere">{environment.name}</span>
        <span className="wrap-anywhere text-muted-foreground">
          {environment.repositories.map(repoRefLabel).join(", ")}
        </span>
      </div>
      <span className="w-24 shrink-0 text-muted-foreground max-sm:hidden">Private</span>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            size="icon-sm"
            className="shrink-0 text-muted-foreground"
            title="Environment options"
            aria-label={environment.name + " options"}
          >
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuItem disabled={!catalog} onSelect={() => setDialog("edit")}>
            <PencilIcon />
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => setDialog("delete")}>
            <Trash2Icon />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog === "edit" && catalog && (
        <EnvironmentManager
          catalog={catalog}
          trigger={trigger}
          edit={environment}
          list={list}
          onClose={close}
        />
      )}
      {dialog === "delete" && <DeleteEnvironment environment={environment} onClose={close} />}
    </li>
  );
}

/** Saved environments, listed to create, search, edit and delete. */
export function EnvironmentSettings() {
  const catalog = useWorkspaceCatalog(true);
  const supported = !!catalog.data?.workspaceEnvironments;
  const list = useEnvironmentList(supported);
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const createTrigger = useRef<HTMLButtonElement>(null);
  const needle = search.trim().toLowerCase();
  const results = (list.data ?? []).filter((environment) => matches(environment, needle));
  if (catalog.isPending) return <p role="status">Loading environments…</p>;
  if (catalog.error)
    return (
      <div className="grid justify-items-start gap-2">
        <p role="alert" className="text-destructive">
          {errorMessage(catalog.error)}
        </p>
        <Button variant="outline" type="button" onClick={() => void catalog.refetch()}>
          Try again
        </Button>
      </div>
    );
  if (!supported)
    return <p className="text-muted-foreground">Saved environments are unavailable here.</p>;
  return (
    <div className="grid gap-6">
      <p className="-mt-2 text-muted-foreground">
        Save the repositories and toolchain a chat needs, then pick them when you start one.
      </p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-64">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search environments"
            placeholder="Search"
            className="pl-8"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <Button
          ref={createTrigger}
          type="button"
          aria-haspopup="dialog"
          onClick={() => setCreating(true)}
        >
          <PlusIcon />
          Create environment
        </Button>
        {creating && catalog.data && (
          <EnvironmentManager
            catalog={catalog.data}
            trigger={createTrigger}
            create
            list={list}
            onClose={() => setCreating(false)}
          />
        )}
      </div>
      <div className="grid">
        <div className="flex items-center gap-4 border-b pb-3 text-muted-foreground">
          <span className="flex-1">Environments</span>
          <span className="w-24 shrink-0 max-sm:hidden">Sharing</span>
          {/* Room for each row's menu button. */}
          <span className="w-7 shrink-0" />
        </div>
        {list.isPending ? (
          <p role="status" className="py-6 text-muted-foreground">
            Loading environments…
          </p>
        ) : list.error ? (
          <div className="grid justify-items-start gap-2 py-6">
            <p role="alert" className="text-destructive">
              {errorMessage(list.error)}
            </p>
            <Button variant="outline" type="button" onClick={() => void list.refetch()}>
              Try again
            </Button>
          </div>
        ) : results.length ? (
          <ul aria-label="Environments" className="divide-y">
            {results.map((environment) => (
              <EnvironmentRow
                key={environment.id}
                environment={environment}
                catalog={catalog.data}
                list={list}
              />
            ))}
          </ul>
        ) : (
          <p className="py-6 text-muted-foreground">
            {needle && list.data.length
              ? "No matching environments."
              : "No saved environments yet."}
          </p>
        )}
      </div>
    </div>
  );
}
