import { ArrowDownIcon, ArrowUpIcon, CornerDownLeftIcon } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import type { SlashCommand } from "@/lib/commands";

/** Keep focus in the textarea. Only a single leading command can take over Enter. */
export function useSlashCommands(
  input: RefObject<HTMLTextAreaElement | null>,
  commands: SlashCommand[] | undefined,
  value: string,
  onChange: (value: string) => void,
) {
  const id = useId();
  const selected = useRef<HTMLDivElement>(null);
  // null closes the list. An edit starts over at the first available command.
  const [highlight, setHighlight] = useState<string | null>(null);
  const matches =
    commands && highlight !== null && value.startsWith("/")
      ? commands.filter((command) => command.name.startsWith(value.toLowerCase()))
      : [];
  const available = matches.filter((command) => !command.disabled);
  const active = available.find((command) => command.name === highlight) ?? available[0];
  const open = matches.length > 0;
  // On a scrolled task board the input can be right against the top edge.
  useLayoutEffect(() => {
    if (open) input.current?.scrollIntoView({ block: "nearest" });
  }, [input, open]);
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [active?.name]);

  function run(command = active) {
    if (!command || command.disabled) return;
    input.current?.focus({ preventScroll: true });
    setHighlight(null);
    onChange("");
    command.run();
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || event.shiftKey) return false;
    if (event.key === "Enter") {
      if (!event.repeat) run();
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      if (active) {
        const next = available.indexOf(active) + (event.key === "ArrowUp" ? -1 : 1);
        setHighlight(available.at(next % available.length)!.name);
      }
    } else if (event.key === "Escape") {
      setHighlight(null);
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  return {
    open,
    run,
    handleKey,
    inputProps: {
      "aria-autocomplete": commands ? ("list" as const) : undefined,
      "aria-controls": open ? id : undefined,
      "aria-activedescendant": active ? id + active.name : undefined,
      onFocus: () => setHighlight(""),
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
        setHighlight("");
        onChange(event.target.value);
      },
    },
    menu: open && (
      <Popover open onOpenChange={() => setHighlight(null)}>
        <PopoverAnchor virtualRef={input} />
        <PopoverContent
          id={id}
          role="listbox"
          aria-label="Slash commands"
          side="top"
          avoidCollisions={false}
          align="start"
          sideOffset={8}
          collisionPadding={8}
          className="max-h-[min(18rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) scroll-p-1 gap-0 overflow-y-auto overscroll-contain p-1 shadow-lg"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (event.isComposing) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (
              event.target instanceof Node &&
              input.current?.parentElement?.contains(event.target)
            )
              event.preventDefault();
          }}
        >
          {matches.map((command) => (
            <div
              key={command.name}
              id={id + command.name}
              ref={command === active ? selected : undefined}
              role="option"
              aria-selected={command === active}
              aria-disabled={command.disabled}
              className="flex min-h-8 shrink-0 cursor-pointer items-center gap-2.5 px-2.5 py-1.5 text-xs font-normal select-none aria-disabled:cursor-default aria-disabled:opacity-60 aria-selected:bg-accent aria-selected:text-accent-foreground"
              onPointerMove={() => {
                if (!command.disabled) setHighlight(command.name);
              }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run(command)}
            >
              <command.icon className="size-4 shrink-0 text-muted-foreground" />
              <span>
                {command.name.slice(1)}{" "}
                <span className="ml-1 text-[0.8125rem] text-muted-foreground">{command.label}</span>
              </span>
              {command === active && <CornerDownLeftIcon className="ml-auto size-3.5 shrink-0" />}
            </div>
          ))}
        </PopoverContent>
      </Popover>
    ),
    footer: open && (
      <>
        <span aria-hidden="true" className="flex items-center gap-1 text-xs text-muted-foreground">
          <Kbd>
            <ArrowUpIcon />
          </Kbd>
          <Kbd>
            <ArrowDownIcon />
          </Kbd>
          <span className="max-[360px]:hidden">Navigate</span>
          <Kbd className="ml-2">Esc</Kbd> Dismiss
        </span>
        <Button type="submit" className="ml-auto" disabled={!active}>
          Run <CornerDownLeftIcon />
        </Button>
      </>
    ),
  };
}
