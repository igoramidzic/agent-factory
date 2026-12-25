import type { TaskDto } from "@af/core/api-contract";
import { ChevronDownIcon, CloudIcon, FolderGit2Icon, SettingsIcon } from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { EnvironmentManager } from "@/components/environments";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useEnvironmentList } from "@/hooks/use-environments";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { taskTarget } from "@/lib/format";

/**
 * Editing the saved environment a chat started from. `edit` is absent where it can't be edited:
 * someone else's chat, or an environment that has since been deleted.
 */
export function useEnvironmentEditor(task: TaskDto | undefined) {
  const catalog = useWorkspaceCatalog(true);
  const environment = task?.mine ? task.environment : undefined;
  const supported = !!catalog.data?.workspaceEnvironments;
  const list = useEnvironmentList(!!environment && supported);
  const saved = environment && supported && list.data?.find((entry) => entry.id === environment.id);
  const trigger = useRef<HTMLButtonElement>(null);
  /** The chat it was opened from, so it never carries over to another. */
  const [editing, setEditing] = useState<string>();
  return {
    trigger,
    edit: saved && task ? () => setEditing(task.id) : undefined,
    dialog: saved && catalog.data && editing === task?.id && (
      <EnvironmentManager
        catalog={catalog.data}
        trigger={trigger}
        edit={saved}
        list={list}
        onClose={() => setEditing(undefined)}
      />
    ),
  };
}

/**
 * Where a chat works, under its box: its environment or repository. That is settled once the
 * chat has started, so its menu edits the environment instead of choosing another.
 */
export function ChatPlace({
  task,
  onEdit,
  trigger,
}: {
  task: TaskDto;
  onEdit?: (() => void) | undefined;
  trigger?: RefObject<HTMLButtonElement | null>;
}) {
  const opening = useRef(false);
  const target = taskTarget(task);
  const name = task.environment?.name ?? target;
  if (!name) return null;
  const Icon = task.environment ? CloudIcon : FolderGit2Icon;
  const label = (
    <>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate">{name}</span>
    </>
  );
  if (!task.environment || !onEdit)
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
          aria-label={"Environment, " + name}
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
          <SettingsIcon /> Edit environment
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
