import type { ChatProject, TaskDto } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDownIcon,
  EllipsisIcon,
  FolderIcon,
  FolderInputIcon,
  FolderPlusIcon,
  LayersIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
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
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { projectKey, useChatProjects, useProjectParam } from "@/hooks/use-chat-projects";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

type Change = { action: "create" } | { action: "rename" | "delete"; project: ChatProject };

function ProjectDialog({
  change,
  close,
  trigger,
  created,
}: {
  change: Change;
  close: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
  created?: (id: string) => void;
}) {
  const { client, user } = useSession();
  const cache = useQueryClient();
  const { selected, choose } = useProjectParam();
  const [name, setName] = useState(change.action === "rename" ? change.project.name : "");
  const deleting = change.action === "delete";
  const save = useMutation({
    mutationFn: async () => {
      if (change.action === "delete") {
        await client.deleteChatProject(change.project.id);
        return null;
      }
      return client.saveChatProject({
        ...(change.action === "rename" && { id: change.project.id }),
        name: name.trim(),
      });
    },
    onSuccess: (project) => {
      void cache.invalidateQueries({ queryKey: projectKey(user.id) });
      if (change.action === "delete") {
        void cache.invalidateQueries({ queryKey: ["tasks"] });
        if (selected === change.project.id) choose(null);
      } else if (change.action === "create" && project) created?.(project.id);
      close();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close();
      }}
    >
      <DialogContent
        showCloseButton={!save.isPending}
        onCloseAutoFocus={(event) => {
          if (trigger.current) {
            event.preventDefault();
            trigger.current.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {deleting
              ? "Delete project?"
              : change.action === "rename"
                ? "Rename project"
                : "New project"}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {deleting ? (
              <>
                All chats in <strong>{change.project.name}</strong> will stay in Chats, outside the
                project.
              </>
            ) : (
              "Group related chats, even when they use different repositories."
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            // The picker can be inside the new chat form. Portal events bubble up.
            event.stopPropagation();
            event.preventDefault();
            if (!save.isPending && (deleting || name.trim())) save.mutate();
          }}
        >
          {!deleting && (
            <label className="grid gap-1.5">
              Project name
              <Input
                autoFocus
                required
                maxLength={80}
                value={name}
                disabled={save.isPending}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
          )}
          {save.error && (
            <p role="alert" className="text-destructive">
              {errorMessage(save.error)}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={save.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="submit"
              variant={deleting ? "destructive" : "default"}
              disabled={save.isPending || (!deleting && !name.trim())}
            >
              {deleting
                ? "Delete project"
                : change.action === "rename"
                  ? "Save name"
                  : "Create project"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function NewProject() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="New project"
        title="New project"
        onClick={() => setOpen(true)}
      >
        <FolderPlusIcon />
      </Button>
      {open && (
        <ProjectDialog
          trigger={trigger}
          change={{ action: "create" }}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function ProjectActions({ project }: { project: ChatProject }) {
  const [change, setChange] = useState<Change>();
  const trigger = useRef<HTMLButtonElement>(null);
  const start = "New chat in " + project.name;
  return (
    <>
      <Button variant="ghost" size="icon-sm" asChild>
        <Link
          to={"/tasks?project=" + encodeURIComponent(project.id)}
          aria-label={start}
          title={start}
        >
          <PlusIcon />
        </Link>
      </Button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={"Options for " + project.name}
            title="Project options"
          >
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem onSelect={() => setChange({ action: "rename", project })}>
            <PencilIcon />
            Rename project
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => setChange({ action: "delete", project })}
          >
            <Trash2Icon />
            Delete project
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {change && (
        <ProjectDialog change={change} trigger={trigger} close={() => setChange(undefined)} />
      )}
    </>
  );
}

function ProjectOptions({
  projects,
  selected,
  choose,
  children,
}: {
  projects: ChatProject[];
  selected?: string | null;
  choose: (id: string | null) => void;
  children?: ReactNode;
}) {
  return (
    <DropdownMenuContent align="start" className="w-56 max-w-[calc(100vw-2rem)]">
      <DropdownMenuLabel>{children ? "Project" : "Move to project"}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={selected ?? ""}
        onValueChange={(value) => choose(value || null)}
      >
        <DropdownMenuRadioItem value="">No project</DropdownMenuRadioItem>
        {projects.map((project) => (
          <DropdownMenuRadioItem key={project.id} value={project.id}>
            <FolderIcon />
            <span className="min-w-0 truncate" title={project.name}>
              {project.name}
            </span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      {children}
    </DropdownMenuContent>
  );
}

export function MoveChat({ task, projects }: { task: TaskDto; projects: ChatProject[] }) {
  const { client } = useSession();
  const cache = useQueryClient();
  const move = useMutation({
    mutationFn: (projectId: string | null) => client.moveChat(task.id, { projectId }),
    onSuccess: (task) => applyTaskChange(cache, { kind: "upsert", task }),
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          title="Move to project"
          aria-label={"Move " + task.title + " to project"}
          disabled={move.isPending}
          className="text-muted-foreground hover:text-foreground"
        >
          <FolderInputIcon className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <ProjectOptions
        projects={projects}
        selected={task.projectId}
        choose={(id) => {
          if ((task.projectId ?? null) !== id) move.mutate(id);
        }}
      />
    </DropdownMenu>
  );
}

/** Selection lives in the new-chat URL. Changing it keeps the unsent prompt. */
export function ProjectPicker() {
  const { available, projects } = useChatProjects();
  const { selected, choose } = useProjectParam();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!available) return null;
  const list = projects.data?.projects ?? [];
  const label = selected
    ? (list.find((p) => p.id === selected)?.name ??
      (projects.isPending ? "Loading project…" : "Unavailable project"))
    : "Project";
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            ref={trigger}
            title={label}
            aria-label={selected ? "Project, " + label : label}
            className="min-w-0 max-w-full shrink font-normal text-muted-foreground"
          >
            <LayersIcon />
            <span className="truncate">{label}</span>
            <ChevronDownIcon className="size-3 text-muted-foreground/70" />
          </Button>
        </DropdownMenuTrigger>
        <ProjectOptions projects={list} selected={selected} choose={choose}>
          {projects.error && (
            <DropdownMenuItem onSelect={() => void projects.refetch()}>
              Retry projects
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setOpen(true)}>
            <FolderPlusIcon />
            New project
          </DropdownMenuItem>
        </ProjectOptions>
      </DropdownMenu>
      {open && (
        <ProjectDialog
          trigger={trigger}
          change={{ action: "create" }}
          close={() => setOpen(false)}
          created={choose}
        />
      )}
    </>
  );
}
