import type { AgentContext } from "@af/core/api-contract";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { ContextMeter } from "@/components/context-meter";
import { ComposerAction, type ComposerActionProps } from "@/components/composer-action";
import { DictatedText, MicrophoneButton, Waveform } from "@/components/dictation";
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
import { useDictation } from "@/hooks/use-dictation";
import { useStrayTyping } from "@/hooks/use-stray-typing";
import { longPasteText } from "@/lib/chat-files";
import type { SlashCommand } from "@/lib/commands";
import { cn } from "@/lib/utils";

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
  /**
   * Stands in while the page's own box is on its way. The shared box keeps the controls it
   * showed last, out of reach, so moving between chats doesn't blank and redraw them.
   */
  held?: boolean;
  /**
   * The chat's history is still loading. What the empty box should say isn't known yet: it says
   * nothing, then fades in. The context meter stays at the last chat's, then moves to this one's.
   */
  settling?: boolean;
  /** Changes when the page wants the text box focused, such as on arrival. */
  focusKey?: string | number | undefined;
  /** Which project the new chat will belong to. */
  projectId?: string | undefined;
  /** The card behind the box, such as the messages waiting in line. */
  setup?: ReactNode;
  /** One row, with the buttons beside the text: for a chat that is under way. */
  slim?: boolean;
  /** Under the box on the left: where the chat works, such as its project. */
  place?: ReactNode;
  /** Under the box on the right: how it works, such as the model picker. */
  settings?: ReactNode;
  /** How full the agent's context is, shown after the settings. */
  context?: AgentContext | undefined;
  /** More controls inside the box, before the microphone and the send button. */
  footer?: ReactNode;
  /** The last of them: the send button. With it, the message can be dictated. */
  action?: ComposerActionProps;
  /** It can be dictated also without a send button of its own. */
  dictated?: boolean;
  /** Names the form, for a button outside it that sends the message. */
  id?: string;
}

const FIELD =
  "row-start-2 max-h-[min(40dvh,16rem)] min-w-0 scroll-mt-48 resize-none border-0 text-sm focus-visible:ring-0 disabled:bg-transparent md:text-sm dark:bg-transparent dark:disabled:bg-transparent";
const ROOMY_FIELD = "col-span-full min-h-[4.5rem] px-3.5 py-3 [@media(max-height:480px)]:min-h-10";
// As tall as the buttons beside it, which stay at the bottom as it grows.
const SLIM_FIELD = "col-start-2 my-1.5 min-h-8 px-2 py-1";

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
  held = false,
  settling = held,
  focusKey,
  setup,
  slim = false,
  place,
  settings,
  context,
  footer,
  action,
  dictated = !!action,
  id,
}: ComposerConfig) {
  const own = useRef<ComposerField | null>(null);
  const plainPaste = useRef(false);
  const fileCount = attachments?.entries.length ?? 0;
  const previousCount = useRef(fileCount);
  useEffect(() => {
    if (fileCount > previousCount.current) own.current?.focus({ preventScroll: true });
    previousCount.current = fileCount;
  }, [fileCount]);
  const scope = JSON.stringify([files && "task" in files ? files.task?.taskId : name, focusKey]);
  const suggestions = useComposerSuggestions(
    own,
    commands,
    files,
    value,
    onChange,
    scope,
    !!plugins,
    !disabled && !readOnly,
  );
  const dictation = useDictation({
    offered: dictated,
    value,
    onChange,
    onSend: (queue) => (queue && onQueue ? onQueue() : onSend()),
    field: own,
    files,
    scope,
    blocked: disabled || readOnly,
  });
  const dictating = dictation.state !== "idle";
  const listening = dictating && dictation.state !== "finishing";
  /** Something may have been said that is not in the message yet. */
  const speaking = dictating && dictation.state !== "starting";
  const spoken = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useStrayTyping(form, own, !disabled && !readOnly);
  const wasDictating = useRef(false);
  useLayoutEffect(() => {
    if (wasDictating.current === dictating) return;
    wasDictating.current = dictating;
    const elsewhere =
      document.activeElement !== document.body && !form.current?.contains(document.activeElement);
    if (dictating) spoken.current?.focus({ preventScroll: true });
    // Ready to be corrected, right after the words that were just said.
    else if (own.current && !elsewhere) focusAt(own.current, dictation.range.end);
  });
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
  function submitKey(event: KeyboardEvent<HTMLElement>) {
    event.preventDefault();
    if (event.repeat || (!value.trim() && !fileCount && !speaking) || readOnly) return;
    if ((event.metaKey || event.ctrlKey) && onQueue) dictation.send(true);
    else event.currentTarget.closest("form")?.requestSubmit();
  }
  const canDictate = dictation.offered && dictated;
  const field = cn(FIELD, slim ? SLIM_FIELD : ROOMY_FIELD);
  const badges = suggestions.open ? [] : suggestions.pluginBadge;
  return (
    <form
      ref={form}
      id={id}
      data-chat-box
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
        else dictation.send();
      }}
    >
      {setup && (
        <div data-snow-ledge className="mx-3 border border-b-0 border-input text-xs">
          {setup}
        </div>
      )}
      <div
        data-snow-ledge
        // The text box stays the same element in both layouts, so it keeps its focus and caret
        // on the way from a new chat to the chat it starts.
        className={cn(
          "relative grid border border-input bg-card text-card-foreground shadow-md shadow-black/5 transition-colors focus-within:border-ring/60 dark:bg-muted",
          slim ? "grid-cols-[auto_minmax(0,1fr)_auto] px-1.5" : "grid-cols-[auto_minmax(0,1fr)]",
        )}
      >
        {attachments && (
          <div className={cn("col-span-full row-start-1 min-w-0", slim && "-mx-1.5")}>
            <FileTray
              files={attachments}
              moveToMessage={moveToMessage}
              disabled={readOnly || disabled}
            />
          </div>
        )}
        {dictating ? (
          <DictatedText
            ref={spoken}
            aria-label={label}
            aria-keyshortcuts="Escape Enter"
            value={value}
            range={dictation.range}
            tokens={suggestions.inputProps.tokens}
            placeholder={listening ? "Listening…" : "Transcribing…"}
            live={listening}
            className={field}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                dictation.stop();
              } else if (event.key === "Enter" && !event.shiftKey) submitKey(event);
              else if (
                !listening &&
                !dictation.sending &&
                event.key.length === 1 &&
                !event.metaKey &&
                !event.ctrlKey
              ) {
                // The key itself lands in the box, which takes the focus before the browser types it.
                flushSync(dictation.settle);
              }
            }}
          />
        ) : (
          <ComposerInput
            input={own}
            aria-label={label}
            aria-description={
              hint ? `Press Tab to insert “${hint.text}” or Escape to dismiss it.` : undefined
            }
            aria-keyshortcuts={
              hint ? "Tab Escape" : onQueue ? "Meta+Enter Control+Enter" : undefined
            }
            placeholder={hint?.text ?? placeholder}
            value={value}
            disabled={disabled}
            readOnly={readOnly}
            rows={slim ? 1 : 2}
            className={cn(
              field,
              hint && "placeholder:text-muted-foreground",
              settling
                ? "placeholder:opacity-0"
                : "placeholder:transition-opacity placeholder:duration-200 motion-reduce:placeholder:transition-none",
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
                else if (!event.repeat) suggestions.fill(hint.text);
                return;
              }
              if (event.key === "Escape" && onCancelEdit && !readOnly) {
                event.preventDefault();
                event.stopPropagation();
                onCancelEdit();
                return;
              }
              if (event.key === "Enter" && !event.shiftKey) submitKey(event);
            }}
          />
        )}
        {suggestions.menu}
        {attachments && (slim || !suggestions.open) && (
          <div
            inert={held}
            className={cn(
              "col-start-1 self-end",
              slim ? "row-start-2 pb-1.5" : "row-start-3 pb-2 pl-2",
            )}
          >
            <FilePicker add={attachments.add} disabled={disabled || (readOnly && !held)} />
          </div>
        )}
        <div
          inert={held}
          className={cn(
            "flex min-w-0 items-center gap-1 self-end",
            slim ? "col-start-3 row-start-2 pb-1.5" : "row-start-3 min-h-10 px-2 pb-2",
            !slim && (suggestions.open ? "col-span-full" : "col-start-2 justify-end"),
          )}
        >
          {suggestions.open ? (
            <>
              <span className={cn("flex", slim && "max-sm:hidden")}>{suggestions.hint}</span>
              {suggestions.submit}
            </>
          ) : (
            <>
              {listening ? (
                <Waveform
                  levels={dictation.levels}
                  className={cn("mx-1", slim && "w-16 flex-none sm:w-32")}
                />
              ) : (
                footer
              )}
              {canDictate && (
                <MicrophoneButton
                  state={dictation.state}
                  sending={dictation.sending}
                  disabled={!dictating && (disabled || (readOnly && !held))}
                  onStart={dictation.start}
                  onStop={dictation.stop}
                />
              )}
              {action && (
                <ComposerAction
                  {...action}
                  files={fileCount > 0}
                  dictating={dictating}
                  transcribing={dictation.sending}
                  canSend={
                    !dictation.sending &&
                    (speaking && !action.text ? !action.busy && !action.disabled : action.canSend)
                  }
                />
              )}
            </>
          )}
        </div>
        {canDictate && (
          <span role="status" className="sr-only">
            {listening && dictation.state === "recording"
              ? "Listening. Press Escape to stop or Enter to send."
              : dictation.sending
                ? "Sending once your last words are in."
                : dictation.state === "finishing" && "Finishing dictation."}
          </span>
        )}
        {dictation.problem && (
          <p role="alert" className="col-span-full row-start-4 px-3 pb-2.5 text-xs text-negative">
            {dictation.problem}
          </p>
        )}
      </div>
      {(slim || place || settings || context || badges.length > 0) && (
        <ComposerFooter
          held={held}
          settling={settling}
          settings={settings}
          context={context}
          place={
            <>
              {place}
              {badges}
            </>
          }
        />
      )}
    </form>
  );
}

/** Under the box: where the chat works, and how. */
export function ComposerFooter({
  place,
  settings,
  context,
  held = false,
  settling = held,
}: Pick<ComposerConfig, "place" | "settings" | "context" | "held" | "settling">) {
  return (
    // Its height is kept while a chat arrives, so the box above doesn't move.
    <div
      inert={held}
      className="flex min-h-9 min-w-0 items-center justify-between gap-3 px-1.5 pt-1 text-xs"
    >
      <div className="flex min-w-0 items-center gap-1">{place}</div>
      <div className="flex min-w-0 shrink-0 items-center gap-1">
        {settings}
        {context && (
          <span
            // While it settles it still shows the last chat's numbers.
            inert={settling}
            className="flex transition-opacity duration-200 motion-reduce:transition-none starting:opacity-0"
          >
            <ContextMeter context={context} />
          </span>
        )}
      </div>
    </div>
  );
}

interface Dock {
  /** Where the one box lives. Each page's slot takes it in. */
  node: HTMLDivElement;
  publish: (config: ComposerConfig | null) => void;
  subscribe: (listener: () => void) => () => void;
  current: () => ComposerConfig | null;
}

const DockContext = createContext<Dock | null>(null);

/** Follow the selection without redrawing the sidebar on every keystroke. */
export function useComposerProjectId() {
  const dock = useContext(DockContext);
  return useSyncExternalStore(
    dock?.subscribe ?? (() => () => undefined),
    () => dock?.current()?.projectId,
    () => undefined,
  );
}

function createDock(): Dock {
  let config: ComposerConfig | null = null;
  let last: ComposerConfig | null = null;
  const listeners = new Set<() => void>();
  const node = document.createElement("div");
  node.dataset.slot = "composer-dock";
  return {
    node,
    publish(next) {
      if (next?.held && last)
        // Its controls, but never the files waiting in another chat.
        config = {
          ...next,
          footer: last.footer,
          place: next.place ?? last.place,
          settings: last.settings,
          attachments: last.attachments && { ...last.attachments, entries: [] },
        };
      else config = next;
      if (config && (config.held || config.settling))
        config = { ...config, context: config.context ?? last?.context };
      if (config && !config.held) last = config;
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
    return () => {
      if (dock.node.parentNode !== here) return;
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
