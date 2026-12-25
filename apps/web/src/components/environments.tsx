import type { CatalogResponse, WorkspaceEnvironment } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CloudIcon,
  CheckIcon,
  ChevronDownIcon,
  SettingsIcon,
  GitBranchIcon,
  LoaderIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { chatPickerContentClass, resolveRepositories } from "@/components/chat-repositories";
import { useNavigate } from "react-router";
import { ChooseEnvironmentRepos } from "@/components/environment-chooser";
import { applyTaskChange } from "@/lib/task-updates";
import { EnvironmentTargets } from "@/components/environment-targets";
import { EnvironmentRepositories } from "@/components/environment-repositories";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { environmentsKey, type useEnvironments } from "@/hooks/use-environments";
import type { Draft, SelectedRepo } from "@/lib/drafts";
import {
  choiceName,
  environmentChoices,
  profileLabel,
  repoLabel,
  targetFirst,
} from "@/lib/environments";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

type Manager = ReturnType<typeof useEnvironments>;
type EditorValues = {
  name: string;
  profile: WorkspaceEnvironment["profile"];
  instructions?: string;
  choices: SelectedRepo[];
};
type Choose = (repos: SelectedRepo[], environment?: Draft["environment"]) => void;
type Change = { action: "create" } | { action: "edit" | "delete"; item: WorkspaceEnvironment };

function filterEnvironments(items: WorkspaceEnvironment[] | undefined, search: string) {
  const needle = search.trim().toLowerCase();
  return (items ?? []).filter(
    (env) =>
      env.name.toLowerCase().includes(needle) ||
      env.repositories.some(({ tla, repo }) => (tla + "/" + repo).toLowerCase().includes(needle)),
  );
}

function EnvironmentEditor({
  initial,
  saveLabel,
  catalog,
  disabled,
  onSave,
  onCancel,
}: {
  initial: EditorValues;
  saveLabel: string;
  catalog: CatalogResponse;
  disabled: boolean;
  onSave: (values: EditorValues) => void;
  onCancel: () => void;
}) {
  const [notes, setNotes] = useState(initial.instructions ?? "");
  const [name, setName] = useState(initial.name);
  const [profile, setProfile] = useState(initial.profile);
  const [choices, setChoices] = useState(initial.choices);
  const [target, setTarget] = useState(0);
  const ready = !!name.trim() && !!choices[target] && choices.every((repo) => !!repo.slug);
  return (
    <form
      className="grid min-w-0 grid-cols-1 gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!disabled && ready)
          onSave({
            name: name.trim(),
            profile,
            choices: targetFirst(choices, target),
            ...(notes.trim() && { instructions: notes.trim() }),
          });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
        <label className="grid min-w-0 gap-1.5">
          Environment name
          <Input
            required
            autoFocus
            maxLength={80}
            placeholder="Checkout service"
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={disabled}
          />
        </label>
        <div className="grid gap-1.5">
          <span>Project type</span>
          <Select
            value={profile}
            disabled={disabled}
            onValueChange={(next) => setProfile(next as WorkspaceEnvironment["profile"])}
          >
            <SelectTrigger aria-label="Project type" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {Object.entries(profileLabel).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="-mt-2 text-muted-foreground">
        Repository settings take priority. Unconfigured types use the default image.
      </p>
      <EnvironmentRepositories
        catalog={catalog}
        choices={choices}
        change={setChoices}
        target={target}
        setTarget={setTarget}
        disabled={disabled}
      />
      <label className="grid gap-1.5">
        Setup notes
        <textarea
          className="h-16 resize-none border border-input p-2"
          placeholder="Optional guidance for future chats"
          maxLength={2000}
          value={notes}
          disabled={disabled}
          onChange={(e) => setNotes(e.target.value)}
        />
      </label>
      <DialogFooter className="flex-row justify-end">
        <Button type="button" variant="outline" disabled={disabled} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={disabled || !ready}>
          {disabled && <LoaderIcon className="animate-spin" />}
          {saveLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function EnvironmentManager(
  props: {
    catalog: CatalogResponse;
    trigger: RefObject<HTMLButtonElement | null>;
  } & (
    | { manager: Manager; repositories: SelectedRepo[]; choose: Choose }
    | { edit: WorkspaceEnvironment; list: Manager["list"]; onClose: () => void }
    // Only the new environment's setup, away from the composer, as in settings.
    | { create: true; list: Manager["list"]; onClose: () => void }
  ),
) {
  const { catalog, trigger } = props;
  const manager = "manager" in props ? props.manager : undefined;
  const list = "list" in props ? props.list : props.manager.list;
  const selected = manager?.selected;
  const projectId = manager?.projectId;
  const repositories = "repositories" in props ? props.repositories : [];
  const close = () => ("onClose" in props ? props.onClose() : props.manager.setDialog(null));
  const { client, user } = useSession();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [filter, setFilter] = useState("");
  const [manual, setManual] = useState<SelectedRepo[]>();
  const [change, setChange] = useState<Change | undefined>(
    "edit" in props
      ? { action: "edit", item: props.edit }
      : manager?.create || "create" in props
        ? { action: "create" }
        : undefined,
  );
  const item = change && change.action !== "create" ? change.item : undefined;
  function selectItem(environment: WorkspaceEnvironment, current = catalog) {
    if ("choose" in props)
      props.choose(environmentChoices(environment, current), {
        id: environment.id,
        version: environment.version,
      });
    close();
  }
  const mutation = useMutation({
    mutationFn: async (values?: EditorValues) => {
      if (change?.action === "delete") {
        await client.deleteEnvironment(change.item.id, change.item.version);
        return;
      }
      if (!values) throw new Error("Choose repositories before saving.");
      const { current, refs } = await resolveRepositories(client, values.choices);
      cache.setQueryData(["catalog"], current);
      const saved = await client.saveEnvironment({
        ...(item && { id: item.id, version: item.version }),
        name: values.name,
        profile: values.profile,
        ...(values.instructions && { instructions: values.instructions }),
        repositories: refs,
      });
      return { saved, current };
    },
    onSuccess: (result) => {
      const queryKey = environmentsKey(user.id);
      cache.setQueryData<WorkspaceEnvironment[]>(queryKey, (prev = []) => {
        const rest = prev.filter((entry) => entry.id !== item?.id);
        return result ? [result.saved, ...rest] : rest;
      });
      void cache.invalidateQueries({ queryKey });
      if (result) selectItem(result.saved, result.current);
      else {
        if ("choose" in props && selected?.id === item?.id) props.choose([]);
        setChange(undefined);
      }
    },
    onError: () => void list.refetch(),
  });

  const request = useRef<{ key: string; id: string } | null>(null);
  const start = useMutation({
    mutationFn: async (choices: SelectedRepo[]) => {
      const { refs } = await resolveRepositories(client, choices);
      const [primary, ...contextRepos] = refs;
      if (!primary) throw Error("Choose a repository.");
      const key = JSON.stringify([projectId, refs]);
      if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
      return client.createConversation({
        ...primary,
        ...(contextRepos.length ? { contextRepos } : {}),
        ...(projectId && { projectId }),
        setupEnvironment: true,
        prompt: "Set up this environment",
        requestId: request.current.id,
      });
    },
    onSuccess: (task) => {
      applyTaskChange(cache, { kind: "upsert", task });
      void cache.invalidateQueries({ queryKey: ["catalog"] });
      void navigate("/c/" + task.id);
    },
  });
  const results = filterEnvironments(list.data, filter);
  function restoreFocus(event: Event) {
    if (trigger.current) {
      event.preventDefault();
      trigger.current.focus();
    }
  }
  const back = () => {
    if ("edit" in props || "create" in props || manager?.create) return close();
    setManual(undefined);
    start.reset();
    mutation.reset();
    setChange(undefined);
  };
  if (change?.action === "create" && !manual)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !start.isPending) back();
        }}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-y-auto sm:max-w-lg"
          showCloseButton={!start.isPending}
          onCloseAutoFocus={restoreFocus}
        >
          <ChooseEnvironmentRepos
            catalog={catalog}
            initial={repositories}
            busy={start.isPending}
            onStart={(choices) => start.mutate(choices)}
            onCancel={back}
            onManual={(choices) => setManual(choices)}
          />
          {start.error && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(start.error)}
            </p>
          )}
        </DialogContent>
      </Dialog>
    );
  const deleting = change?.action === "delete";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) close();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-y-auto sm:max-w-lg"
        showCloseButton={!mutation.isPending}
        onCloseAutoFocus={restoreFocus}
      >
        <DialogHeader className="pr-6">
          <DialogTitle>
            {deleting
              ? "Delete environment?"
              : change
                ? item
                  ? "Edit environment"
                  : "New environment"
                : "Environments"}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {deleting ? (
              <>
                Remove <strong>{item?.name}</strong> from your saved setups? Existing chats and
                their changes will stay available.
              </>
            ) : "edit" in props ? (
              "Changes apply to future chats. Existing chats keep their original environment."
            ) : change ? (
              "Each chat gets its own workspace. Commands can reuse installed packages until that workspace expires."
            ) : (
              "Save a group of repositories and a preferred toolchain for your chats."
            )}
          </DialogDescription>
        </DialogHeader>
        {!change ? (
          <>
            {!!list.data?.length && (
              <Input
                aria-label="Search environments"
                placeholder="Search environments or repositories"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            )}
            {list.isPending ? (
              <p role="status">Loading environments…</p>
            ) : list.error ? (
              <div className="grid gap-2">
                <p role="alert" className="text-destructive">
                  {errorMessage(list.error)}
                </p>
                <Button variant="outline" type="button" onClick={() => void list.refetch()}>
                  Retry
                </Button>
              </div>
            ) : results.length ? (
              <ul className="divide-y border-y">
                {results.map((env) => {
                  const choices = environmentChoices(env, catalog);
                  const unavailable = choices.some((entry) => !entry.slug);
                  return (
                    <li key={env.id} className="flex min-w-0 items-center gap-1 py-1.5">
                      <button
                        type="button"
                        disabled={unavailable}
                        aria-label={"Use " + env.name}
                        onClick={() => selectItem(env)}
                        className="grid min-w-0 flex-1 cursor-pointer grid-cols-1 gap-0.5 px-2 py-1.5 text-left hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default"
                      >
                        <span className="flex min-w-0 items-center gap-2 font-medium">
                          <span className="min-w-0 wrap-anywhere">{env.name}</span>
                          {selected?.id === env.id && !manager?.problem && (
                            <CheckIcon className="size-3.5 shrink-0" />
                          )}
                        </span>
                        <span className="text-muted-foreground">
                          {profileLabel[env.profile]} ·{" "}
                          {choices.length === 1 ? "1 repository" : choices.length + " repositories"}
                        </span>
                        <span className="wrap-anywhere text-muted-foreground">
                          {choices.map(repoLabel).join(", ")}
                        </span>
                        {unavailable && (
                          <span className="text-destructive">
                            Edit to replace unavailable repositories.
                          </span>
                        )}
                      </button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        title="Edit environment"
                        aria-label={"Edit " + env.name}
                        onClick={() => setChange({ action: "edit", item: env })}
                      >
                        <PencilIcon />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        title="Delete environment"
                        aria-label={"Delete " + env.name}
                        onClick={() => setChange({ action: "delete", item: env })}
                      >
                        <Trash2Icon />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="border border-dashed px-3 py-6 text-center text-muted-foreground">
                {" "}
                {filter && list.data?.length
                  ? "No matching environments."
                  : "No saved environments yet."}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                onClick={() => setChange({ action: "create" })}
                disabled={!list.isSuccess}
              >
                <PlusIcon />
                New environment
              </Button>
            </DialogFooter>
          </>
        ) : deleting ? (
          <DialogFooter>
            <Button type="button" variant="outline" disabled={mutation.isPending} onClick={back}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate(undefined)}
            >
              Delete environment
            </Button>
          </DialogFooter>
        ) : (
          <EnvironmentEditor
            saveLabel={
              "edit" in props
                ? "Save changes"
                : "create" in props
                  ? "Save environment"
                  : "Save and use"
            }
            catalog={catalog}
            disabled={mutation.isPending}
            initial={{
              name: item?.name ?? "",
              profile: item?.profile ?? "auto",
              choices: item ? environmentChoices(item, catalog) : (manual ?? repositories),
              instructions: item?.instructions ?? "",
            }}
            onSave={(values) => mutation.mutate(values)}
            onCancel={back}
          />
        )}
        {mutation.error && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {errorMessage(mutation.error)}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

const defaultEnvironment = "Default environment";

function EnvironmentOptions({
  isDefault,
  manager,
  catalog,
  choose,
  disabled,
}: {
  isDefault: boolean;
  manager: Manager;
  catalog: CatalogResponse;
  choose: Choose;
  disabled: boolean;
}) {
  const [search, setSearch] = useState("");
  const { list } = manager;
  const results = filterEnvironments(list.data, search);
  const showDefault = defaultEnvironment.toLowerCase().includes(search.trim().toLowerCase());
  const showEmpty = !results.length && !(search.trim() && showDefault);
  return (
    <Command
      shouldFilter={false}
      loop
      // Highlighted from the start, whether or not the list has loaded by the time this opens.
      defaultValue="default"
      label="Search environments"
      className="min-h-0 min-w-0 bg-transparent"
    >
      <CommandInput
        aria-label="Search environments"
        placeholder="Work in"
        value={search}
        onValueChange={setSearch}
      />
      <CommandList>
        <CommandGroup>
          {showDefault && (
            <CommandItem
              value="default"
              aria-label={defaultEnvironment}
              aria-checked={isDefault}
              data-checked={isDefault}
              disabled={disabled}
              onSelect={() => {
                if (!isDefault) choose([]);
                manager.setPicking(false);
              }}
            >
              <CloudIcon />
              <span>{defaultEnvironment}</span>
            </CommandItem>
          )}
          {!list.error &&
            !showEmpty &&
            results.map((env) => {
              const choices = environmentChoices(env, catalog);
              const unavailable = choices.some((entry) => !entry.slug);
              const checked = manager.selected?.id === env.id && !manager.problem;
              return (
                <CommandItem
                  key={env.id}
                  value={env.id}
                  aria-label={env.name}
                  aria-checked={checked}
                  data-checked={checked}
                  disabled={disabled || unavailable}
                  onSelect={() => {
                    if (!checked) choose(choices, { id: env.id, version: env.version });
                    manager.setPicking(false);
                  }}
                >
                  <CloudIcon />
                  <span className="min-w-0 flex-1 truncate" title={env.name}>
                    {env.name}
                  </span>
                </CommandItem>
              );
            })}
        </CommandGroup>
        {list.error ? (
          <div role="alert" className="flex items-center justify-between gap-2 p-2 text-xs">
            Could not load environments.
            <Button type="button" variant="outline" size="sm" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          showEmpty && (
            <div role="status" className="py-6 text-center text-xs text-muted-foreground">
              {list.isPending
                ? "Loading environments…"
                : search.trim()
                  ? "No matching environments."
                  : "No saved environments yet."}
            </div>
          )
        )}
      </CommandList>
    </Command>
  );
}

export function EnvironmentPicker({
  trigger,
  targets,
  setTargets,
  manager,
  catalog,
  selection,
  repositories,
  choose,
  disabled,
}: {
  manager: Manager;
  /** Absent while it loads. The choices wait for it. */
  catalog: CatalogResponse | undefined;
  selection: Draft["environment"];
  trigger: RefObject<HTMLButtonElement | null>;
  targets: string[];
  setTargets: (names: string[]) => void;
  repositories: SelectedRepo[];
  choose: Choose;
  disabled: boolean;
}) {
  const isDefault = !selection && !repositories.length;
  // Only the saved environment's name has to be looked up.
  const naming = manager.checking;
  const label = selection
    ? (manager.selected?.name ?? (naming ? "loading" : "Choose environment"))
    : repositories.length
      ? repositories.map(repoLabel).join(", ")
      : defaultEnvironment;
  const actionClass =
    "h-auto w-full justify-start gap-3 rounded-none px-2.5 py-2.5 text-xs font-normal [&_svg:not([class*='size-'])]:size-4 [&>svg]:text-muted-foreground";
  const openingDialog = useRef(false);
  function openDialog(view: "manage" | "create") {
    openingDialog.current = true;
    manager.setDialog(view);
  }
  return (
    <Popover open={manager.picking} onOpenChange={manager.setPicking}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          ref={trigger}
          className="min-w-0 max-w-full rounded-full font-normal text-foreground hover:bg-foreground/5 aria-expanded:bg-foreground/5 dark:hover:bg-foreground/5 dark:aria-expanded:bg-foreground/5"
          aria-label={selection ? "Environment, " + label : label}
          aria-busy={naming}
          title={naming ? undefined : label}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              manager.setPicking(true);
            }
          }}
        >
          <CloudIcon className="size-3.5" />
          {naming ? (
            <span className="h-2.5 w-20 bg-foreground/10 motion-safe:animate-pulse" />
          ) : (
            <span className="truncate">{label}</span>
          )}
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      {catalog && (
        <PopoverContent
          align="start"
          collisionPadding={12}
          aria-label="Choose environment"
          className={chatPickerContentClass + " max-w-xs"}
          onCloseAutoFocus={(event) => {
            if (openingDialog.current) event.preventDefault();
            openingDialog.current = false;
          }}
        >
          <EnvironmentOptions
            isDefault={isDefault}
            manager={manager}
            catalog={catalog}
            choose={choose}
            disabled={disabled}
          />
          <div className="shrink-0 border-t p-1">
            {selection && repositories.length > 1 && !manager.problem && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className={actionClass}
                    disabled={disabled}
                  >
                    <GitBranchIcon />
                    Edit targets
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-64 max-w-[calc(100vw-2rem)]">
                  <DropdownMenuLabel>Work in</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value="0"
                    onValueChange={(index) =>
                      choose(targetFirst(repositories, Number(index)), selection)
                    }
                  >
                    {repositories.map((repo, i) => (
                      <DropdownMenuRadioItem key={choiceName(repo)} value={String(i)}>
                        <span className="min-w-0 wrap-anywhere">{repoLabel(repo)}</span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                  <EnvironmentTargets
                    catalog={catalog}
                    repositories={repositories}
                    targets={targets}
                    setTargets={setTargets}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={actionClass}
              onClick={() => openDialog("create")}
            >
              <PlusIcon />
              Create environment
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={actionClass}
              onClick={() => openDialog("manage")}
            >
              <SettingsIcon />
              Manage environments
            </Button>
          </div>
        </PopoverContent>
      )}
    </Popover>
  );
}
