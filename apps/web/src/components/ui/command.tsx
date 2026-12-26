import type * as React from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { Command as CommandPrimitive, useCommandState } from "cmdk";
import { cn } from "cn";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon } from "@/components/ui/input-group";
import { SearchIcon, CheckIcon } from "lucide-react";

/** Tells the list above it when the search text changes. */
function SearchWatcher({ onChange }: { onChange: (search: string) => void }) {
  const search = useCommandState((state) => state.search.trim());
  useLayoutEffect(() => onChange(search), [onChange, search]);
  return null;
}

/** Brings an item into view, with its group's heading when it is the group's first. */
function showItem(list: HTMLElement | null, value: string) {
  const item = [...(list?.querySelectorAll("[cmdk-item]") ?? [])].find(
    (entry) => entry.getAttribute("data-value") === value,
  );
  if (!item) return;
  if (!item.previousElementSibling)
    item
      .closest("[cmdk-group]")
      ?.querySelector("[cmdk-group-heading]")
      ?.scrollIntoView({ block: "nearest" });
  item.scrollIntoView({ block: "nearest" });
}

/**
 * cmdk highlights the first item on its own. Here nothing is highlighted until
 * the user moves with the keyboard or the pointer, or types a search, which
 * highlights the top match so that Enter picks it. `defaultValue` starts the
 * highlight on an item. `isResult` keeps a search from highlighting items that are
 * always listed, such as actions below the results.
 */
function Command({
  className,
  defaultValue,
  isResult = () => true,
  children,
  onKeyDown,
  onPointerMove,
  onPointerMoveCapture,
  ...props
}: Omit<
  React.ComponentProps<typeof CommandPrimitive>,
  "value" | "onValueChange" | "asChild" | "ref"
> & {
  isResult?: (value: string) => boolean;
}) {
  const [active, setActive] = useState(defaultValue ?? "no-item");
  const root = useRef<HTMLDivElement>(null);
  const moving = useRef(false);
  const pointing = useRef(false);
  const search = useRef("");
  const cleared = useRef(0);
  // cmdk has already moved its own highlight by the time it reports a change, and only a
  // new value moves it back. So each clear names a different item that does not exist.
  const clear = () => setActive(`no-item-${++cleared.current}`);
  // With a controlled value, cmdk scrolls before its items know which one is highlighted,
  // so it shows the previous one. This runs after it. The pointer never scrolls the list.
  useLayoutEffect(() => {
    if (!pointing.current) showItem(root.current, active);
  }, [active]);
  function onSearch(next: string) {
    if (next === search.current) return;
    search.current = next;
    // cmdk then highlights the top match, if there is one.
    if (!next || !isResult(active)) clear();
  }
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(
        "flex size-full flex-col overflow-hidden rounded-none bg-popover text-popover-foreground",
        className,
      )}
      {...props}
      ref={root}
      value={active}
      onValueChange={(next) => {
        if (moving.current || (search.current && isResult(next))) setActive(next);
        else clear();
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        // cmdk moves the highlight right after this handler returns.
        moving.current = true;
        pointing.current = false;
        queueMicrotask(() => {
          moving.current = false;
        });
      }}
      // Items take the highlight between these two.
      onPointerMoveCapture={(event) => {
        moving.current = true;
        pointing.current = true;
        onPointerMoveCapture?.(event);
      }}
      onPointerMove={(event) => {
        moving.current = false;
        onPointerMove?.(event);
      }}
    >
      <SearchWatcher onChange={onSearch} />
      {children}
    </CommandPrimitive>
  );
}

function CommandDialog({
  title = "Command Palette",
  description = "Search for a command to run...",
  children,
  className,
  showCloseButton = false,
  ...props
}: React.ComponentProps<typeof Dialog> & {
  title?: string;
  description?: string;
  className?: string;
  showCloseButton?: boolean;
}) {
  return (
    <Dialog {...props}>
      <DialogHeader className="sr-only">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <DialogContent
        className={cn("overflow-hidden rounded-none p-0", className)}
        showCloseButton={showCloseButton}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

function CommandInput({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <div data-slot="command-input-wrapper" className="border-b pb-0">
      <InputGroup className="h-8 border-none border-input/30 bg-input/30 shadow-none! *:data-[slot=input-group-addon]:pl-2!">
        <CommandPrimitive.Input
          data-slot="command-input"
          className={cn(
            "w-full text-xs outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
          {...props}
        />
        <InputGroupAddon>
          <SearchIcon className="size-4 shrink-0 opacity-50" />
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

function CommandList({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn(
        "no-scrollbar max-h-72 scroll-py-0 overflow-x-hidden overflow-y-auto outline-none",
        className,
      )}
      {...props}
    />
  );
}

function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn("py-6 text-center text-xs", className)}
      {...props}
    />
  );
}

function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "overflow-hidden text-foreground [&+[cmdk-group]]:mt-1.5 [&+[cmdk-group]]:border-t [&+[cmdk-group]]:pt-1.5 **:[[cmdk-group-heading]]:px-2.5 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-[0.75rem] **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      className={cn("-mx-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function CommandItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "group/command-item relative flex cursor-pointer items-center gap-3 rounded-none px-2.5 py-1.5 text-xs outline-hidden select-none in-data-[slot=dialog-content]:rounded-none! data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&>svg]:text-muted-foreground data-selected:*:[svg]:text-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <CheckIcon className="ml-auto hidden group-data-[checked=true]/command-item:block" />
    </CommandPrimitive.Item>
  );
}

function CommandShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground group-data-selected/command-item:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
};
