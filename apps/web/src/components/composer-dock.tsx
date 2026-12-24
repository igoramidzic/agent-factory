import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useComposerSuggestions } from "@/components/slash-commands";
import type { FileScope } from "@/hooks/use-file-suggestions";
import {
  ComposerInput,
  focusAt,
  promptLimit,
  type ComposerField,
} from "@/components/composer-input";
import { FileDrop, FilePicker, FileTray } from "@/components/chat-files";
import type { ChatFiles } from "@/hooks/use-chat-files";
import { longPasteText } from "@/lib/chat-files";
import type { SlashCommand } from "@/lib/commands";
import { cn, reducedMotion } from "@/lib/utils";

/** What a page puts in the chat box: its words, its buttons and where a message goes. */
export interface ComposerConfig {
  /** The form's name, such as "Start a chat". */
  name: string;
  /** The text box's name, such as "Message the agents". */
  label: string;
  placeholder: string;
  suggestion?: { text: string; dismiss: () => void } | undefined;
  value: string;
  onChange: (value: string) => void;
  /** Called on Enter or the form's submit button. Check whether sending is allowed first. */
  onSend: () => void;
  commands?: SlashCommand[] | undefined;
  files?: FileScope | undefined;
  attachments?: ChatFiles | undefined;
  plugins?: boolean;
  onQueue?: (() => void) | undefined;
  onCancelEdit?: () => void;
  disabled?: boolean;
  readOnly?: boolean;
  describedBy?: string | undefined;
  /** Changes when the page wants the text box focused, such as on arrival. */
  focusKey?: string | number | undefined;
  /** Which environment the new chat will use. */
  environmentId?: string | undefined;
  /** The card behind the box, such as the environment and repositories of a new chat. */
  setup?: ReactNode;
  /** The controls under the text, kept to the right: the model picker, then the send button. */
  footer: ReactNode;
}

/** How the box and its card move: the same curve as the side panel. */
const MOTION = { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
/** How the card behind the box slides: evenly, since it is small and quick ease-outs hide it. */
const TUCK = { duration: 300, easing: "cubic-bezier(0.4, 0, 0.2, 1)" };

/**
 * The card behind the box, which slides up from behind it and back down. Run from script, not
 * CSS transitions: the box is carried between pages, and moving it in the page would cut a
 * transition short.
 */
function Setup({ children }: { children: ReactNode }) {
  // What it showed stays while it slides away.
  const [shown, setShown] = useState(children);
  if (children && children !== shown) setShown(children);
  const open = !!children;
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  useLayoutEffect(() => {
    const room = outer.current;
    const card = inner.current;
    if (was.current === open || !room || !card) return;
    was.current = open;
    if (reducedMotion() || typeof room.animate !== "function") return;
    // In pixels: fractions of a grid row jump halfway instead of sliding when run from script.
    const height = `${card.offsetHeight}px`;
    // No fade: it tucks in behind the box, at an even pace so the move can be seen.
    const rows = [{ height: "0px" }, { height }];
    // `translate`, not `transform`: the resting class sets `translate`, and the two would add up.
    const rise = [{ translate: "0 100%" }, { translate: "0 0" }];
    room.animate(open ? rows : rows.reverse(), TUCK);
    card.animate(open ? rise : rise.reverse(), TUCK);
  }, [open]);
  return (
    <div ref={outer} inert={!open} className={cn("overflow-hidden", !open && "h-0")}>
      <div
        ref={inner}
        data-snow-ledge
        className={cn("mx-3 border border-b-0 border-input text-xs", !open && "translate-y-full")}
      >
        {shown}
      </div>
    </div>
  );
}

/** The chat box itself. */
export function ComposerForm({
  name,
  label,
  placeholder,
  suggestion,
  value,
  onChange,
  onSend,
  commands,
  plugins,
  files,
  attachments,
  onQueue,
  onCancelEdit,
  disabled = false,
  readOnly = false,
  describedBy,
  focusKey,
  setup,
  footer,
}: ComposerConfig) {
  const own = useRef<ComposerField | null>(null);
  const plainPaste = useRef(false);
  const fileCount = attachments?.entries.length ?? 0;
  const previousCount = useRef(fileCount);
  useEffect(() => {
    if (fileCount > previousCount.current) own.current?.focus({ preventScroll: true });
    previousCount.current = fileCount;
  }, [fileCount]);
  const suggestions = useComposerSuggestions(
    own,
    commands,
    files,
    value,
    onChange,
    JSON.stringify([files && "task" in files ? files.task?.taskId : name, focusKey]),
    !!plugins,
    !disabled && !readOnly,
  );
  const moved = useRef(false);
  useEffect(() => {
    const input = own.current;
    if (!moved.current || !input) return;
    moved.current = false;
    focusAt(input);
    input.scrollTop = input.scrollHeight;
  }, [value]);
  function moveToMessage(id: string, text: string) {
    const next = value.trim() ? value.trimEnd() + "\n\n" + text : text;
    if (next.length > promptLimit) return;
    return () => {
      moved.current = true;
      attachments?.remove(id);
      onChange(next);
    };
  }
  const hint =
    !value && !disabled && !readOnly && !attachments?.entries.length ? suggestion : undefined;
  useEffect(() => {
    const input = own.current;
    if (focusKey === undefined || !input) return;
    focusAt(input);
  }, [focusKey]);
  return (
    <form
      aria-label={name}
      className="grid min-w-0 grid-cols-1"
      onKeyDownCapture={(event) => {
        // Paste events don't include modifier keys, so remember the shortcut.
        plainPaste.current =
          event.shiftKey && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "v";
      }}
      onPasteCapture={(event) => {
        const plain = plainPaste.current;
        plainPaste.current = false;
        if (!attachments || disabled || readOnly) return;
        const { files } = event.clipboardData;
        if (files?.length) attachments.add(files);
        else {
          // The setup card has text boxes of its own.
          if (plain || !own.current?.contains(event.target as Node)) return;
          const text = longPasteText(event.clipboardData.getData("text/plain"));
          // Keep steering and queueing usable while files can't be sent, unless
          // the message box would cut the text short.
          if (!text || (attachments.restricted && value.length + text.length <= promptLimit))
            return;
          attachments.addText(text);
        }
        event.preventDefault();
        event.stopPropagation();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (suggestions.open) suggestions.run();
        else onSend();
      }}
    >
      <Setup>{setup}</Setup>
      <div
        data-snow-ledge
        className="relative border border-input bg-card text-card-foreground transition-colors focus-within:border-ring/60 dark:bg-muted"
      >
        {attachments && (
          <FileTray
            files={attachments}
            moveToMessage={moveToMessage}
            disabled={readOnly || disabled}
          />
        )}
        <ComposerInput
          input={own}
          aria-label={label}
          aria-describedby={describedBy}
          aria-description={
            hint ? `Press Tab to insert “${hint.text}” or Escape to dismiss it.` : undefined
          }
          aria-keyshortcuts={hint ? "Tab Escape" : onQueue ? "Meta+Enter Control+Enter" : undefined}
          placeholder={hint?.text ?? placeholder}
          value={value}
          disabled={disabled}
          readOnly={readOnly}
          className={cn(
            "max-h-[min(40dvh,16rem)] min-h-[4.5rem] scroll-mt-48 resize-none border-0 px-3 py-3 text-sm focus-visible:ring-0 disabled:bg-transparent md:text-sm dark:bg-transparent dark:disabled:bg-transparent [@media(max-height:480px)]:min-h-10",
            hint && "placeholder:text-muted-foreground",
          )}
          {...suggestions.inputProps}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (suggestions.handleKey(event)) return;
            if (
              hint &&
              !event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              (event.key === "Tab" || event.key === "Escape")
            ) {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === "Escape") hint.dismiss();
              else if (!event.repeat) onChange(hint.text);
              return;
            }
            if (event.key === "Escape" && onCancelEdit && !readOnly) {
              event.preventDefault();
              event.stopPropagation();
              onCancelEdit();
              return;
            }
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            if (event.repeat || !value.trim() || readOnly) return;
            if ((event.metaKey || event.ctrlKey) && onQueue) onQueue();
            else event.currentTarget.closest("form")?.requestSubmit();
          }}
        />
        {suggestions.menu}
        <div className="flex min-h-10 flex-wrap items-center gap-2 px-2 pb-2">
          {attachments && !suggestions.open && (
            <FilePicker add={attachments.add} disabled={disabled || readOnly} />
          )}
          {!suggestions.open && suggestions.pluginBadge}
          {suggestions.open ? (
            suggestions.footer
          ) : (
            <div className="flex min-w-0 grow basis-44 items-center justify-end gap-1">
              {footer}
            </div>
          )}
        </div>
      </div>
    </form>
  );
}

interface Dock {
  /** Where the one box lives. Each page's slot takes it in. */
  node: HTMLDivElement;
  /** Where it was on screen as the last page let it go. */
  left?: DOMRect | undefined;
  publish: (config: ComposerConfig | null) => void;
  subscribe: (listener: () => void) => () => void;
  current: () => ComposerConfig | null;
}

const DockContext = createContext<Dock | null>(null);

/** Follow the selection without redrawing the sidebar on every keystroke. */
export function useComposerEnvironmentId() {
  const dock = useContext(DockContext);
  return useSyncExternalStore(
    dock?.subscribe ?? (() => () => undefined),
    () => dock?.current()?.environmentId,
    () => undefined,
  );
}

function createDock(): Dock {
  let config: ComposerConfig | null = null;
  const listeners = new Set<() => void>();
  const node = document.createElement("div");
  node.dataset.slot = "composer-dock";
  return {
    node,
    publish(next) {
      config = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    current: () => config,
  };
}

function DockedForm({ dock }: { dock: Dock }) {
  const config = useSyncExternalStore(dock.subscribe, dock.current);
  if (!config) return null;
  // Publish the edit in the same render as the caret change. Waiting for the
  // page's layout effect would briefly put the old draft back under the cursor.
  const change = (value: string) => {
    dock.publish({ ...config, value });
    config.onChange(value);
  };
  return createPortal(<ComposerForm {...config} onChange={change} />, dock.node);
}

/**
 * Keeps one chat box for every page that has one, so moving between a new chat and a chat
 * carries the same box across instead of building another.
 */
export function ComposerDock({ children }: { children: ReactNode }) {
  // Rendered to markup on its own, each page keeps its own box.
  const [dock] = useState(() => (typeof document === "undefined" ? null : createDock()));
  return (
    <DockContext.Provider value={dock}>
      {children}
      {dock && <DockedForm dock={dock} />}
    </DockContext.Provider>
  );
}

/**
 * Pages hold the box in different places, such as beside a chat's details: it slides and
 * stretches from where it was to where it lands instead of jumping.
 */
function glide(node: HTMLElement, from: DOMRect | undefined) {
  if (!from || !from.width || typeof node.animate !== "function") return;
  if (reducedMotion()) return;
  const to = node.getBoundingClientRect();
  const dx = from.left - to.left;
  const dy = from.bottom - to.bottom;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(from.width - to.width) < 1) return;
  node.animate(
    [
      { transform: `translate(${dx}px, ${dy}px)`, width: `${from.width}px` },
      { transform: "none", width: `${to.width}px` },
    ],
    MOTION,
  );
}

/** Whether pages share one chat box, so a page can hold it while its own content arrives. */
export function useComposerDocked() {
  return useContext(DockContext) !== null;
}

/** Where a page shows the chat box. Outside the dock it is the page's own. */
export function Composer(config: ComposerConfig) {
  const dock = useContext(DockContext);
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    dock?.publish(config);
  });
  useLayoutEffect(() => {
    const here = slot.current;
    if (!dock || !here) return;
    here.appendChild(dock.node);
    glide(dock.node, dock.left);
    dock.left = undefined;
    return () => {
      if (dock.node.parentNode !== here) return;
      dock.left = dock.node.getBoundingClientRect();
      here.removeChild(dock.node);
      dock.publish(null);
    };
  }, [dock]);
  return (
    <>
      <div ref={slot} className="min-w-0">
        {!dock && <ComposerForm {...config} />}
      </div>
      {config.attachments && (
        <FileDrop
          slot={slot}
          add={config.disabled || config.readOnly ? undefined : config.attachments.add}
        />
      )}
    </>
  );
}
