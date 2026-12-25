import type { TaskDto } from "@af/core/api-contract";
import { ChevronDownIcon, FolderGit2Icon, FolderIcon, SettingsIcon } from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { ProjectDialog } from "@/components/projects";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTaskProject } from "@/hooks/use-projects";
import { taskTarget } from "@/lib/format";

/**
 * The project a chat belongs to, and editing it. `edit` is absent where it can't be edited:
 * someone else's chat, or a project that has since been deleted.
 */
export function useProjectEditor(task: TaskDto | undefined) {
  const { catalog, project, name, loading } = useTaskProject(task);
  const trigger = useRef<HTMLButtonElement>(null);
  /** The chat it was opened from, so it never carries over to another. */
  const [editing, setEditing] = useState<string>();
  return {
    name,
    loading,
    trigger,
    edit: project && catalog && task ? () => setEditing(task.id) : undefined,
    dialog: project && catalog && editing === task?.id && (
      <ProjectDialog
        project={project}
        catalog={catalog}
        trigger={trigger}
        onClose={() => setEditing(undefined)}
      />
    ),
  };
}

/**
 * Where a chat works, under its box: its project or repository. That is settled once the
 * chat has started, so its menu edits the project instead of choosing another.
 */
export function ChatPlace({
  task,
  project,
  onEdit,
  trigger,
}: {
  task: TaskDto;
  /** The name of the chat's project. */
  project: string | undefined;
  onEdit?: (() => void) | undefined;
  trigger?: RefObject<HTMLButtonElement | null>;
}) {
  const opening = useRef(false);
  const target = taskTarget(task);
  const name = project ?? target;
  if (!name) return null;
  const Icon = project ? FolderIcon : FolderGit2Icon;
  const label = (
    <>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate">{name}</span>
    </>
  );
  if (!project || !onEdit)
    return (
      // As wide as the button's own text, so nothing moves when it becomes one.
      <span
        title={target ?? name}
        className="flex h-7 min-w-0 items-center gap-1 border border-transparent px-2.5"
      >
        {label}
      </span>
    );
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="sm"
          title={name}
          aria-label={"Project, " + name}
          className="max-w-full min-w-0 shrink font-normal text-foreground hover:bg-foreground/5 aria-expanded:bg-foreground/5 dark:hover:bg-foreground/5 dark:aria-expanded:bg-foreground/5"
        >
          {label}
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-auto"
        onCloseAutoFocus={(event) => {
          // The dialog takes the focus, and gives it back to the button when it closes.
          if (opening.current) event.preventDefault();
          opening.current = false;
        }}
      >
        <DropdownMenuItem
          onSelect={() => {
            opening.current = true;
            onEdit();
          }}
        >
          <SettingsIcon /> Edit project
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
