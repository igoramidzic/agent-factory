import { BrandMark } from "@/components/layout/brand-mark";
import { EndHeld, HoldEnd, RevealGrew } from "./reveal";
import type { Source } from "@/lib/sources";
import { OpenSource } from "./source-preview";
import { DocumentsSection, OpenDocument } from "./documents";
import { ChatPlans } from "./plan";
import { ArrowDownIcon, ArrowUpRightIcon } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ContextType,
  type ReactNode,
} from "react";
import type {
  AgentContext,
  ChatSuggestion,
  SuggestionSource,
  TaskDetailDto,
  TaskDto,
} from "@af/core/api-contract";
import { AgentFacts, AgentsSection, KnownAgents, MainChat, OpenAgents } from "@/components/agents";
import {
  hasTaskDetails,
  TaskDetails,
  TaskSummary,
  type PanelToggle,
} from "@/components/task-summary";
import { OpenRequest, type RequestLink } from "./publication-step";
import { OpenSkill, SentText } from "./sent-text";
import { RatedChat } from "@/components/feedback";
import { FROM_MAIN_CHAT, RequesterMessage } from "@/components/message";
import { ChangedFiles, Timeline } from "@/components/timeline";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useSideBySide } from "@/hooks/use-panel";
import type { Rename } from "@/hooks/use-rename";
import { STILL } from "@/components/task-split";
import { useListedAgents, useListedTask } from "@/hooks/use-tasks";
import type { MessageFiles, TimelineItem } from "@/lib/timeline";
import { knownAgents } from "@/lib/agents";
import { knownDocuments } from "@/lib/documents";
import { isActive } from "@/lib/task-list";
import { chatMarkdown, sourceName } from "@/lib/transcript";
import { cn } from "@/lib/utils";

/** The request as asked: a few lines, the rest a click away. */
export function Request({
  text,
  sent = false,
}: {
  text: string;
  /** Written in the message box, so its mentions are chips. */
  sent?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);

  useEffect(() => {
    const element = paragraph.current;
    if (!element || open) return;

    const measure = () => setClipped(element.scrollHeight > element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, open]);

  return (
    <div className="grid grid-cols-1 gap-1.5">
      <p ref={paragraph} className={cn("whitespace-pre-wrap", !open && "line-clamp-5")}>
        {sent ? <SentText text={text} /> : text}
      </p>
      {(open || clipped) && (
        <button
          type="button"
          aria-expanded={open}
          className="justify-self-start text-muted-foreground underline underline-offset-4 hover:text-foreground"
          onClick={() => setOpen(!open)}
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

function Source({ source }: { source: SuggestionSource }) {
  const name = sourceName(source);
  return (
    <li className="grid grid-cols-1 gap-1 border-l-2 pl-3">
      {source.url ? (
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex max-w-full items-center gap-1 justify-self-start text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring"
        >
          <span className="truncate">{name}</span>
          <ArrowUpRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
        </a>
      ) : (
        <p className="truncate text-xs text-muted-foreground">{name}</p>
      )}
      {source.kind === "comment" && source.body && <Request text={source.body} />}
    </li>
  );
}

/**
 * Why a chat was suggested and what it is about, under the message that started it. All of it
 * is shown as written, since other people's words are in it.
 */
function SuggestionDetails({ reason, sources }: ChatSuggestion) {
  return (
    <div className="mt-3 grid grid-cols-1 gap-3 border-t pt-3 text-sm/relaxed wrap-anywhere">
      <p>{reason}</p>
      {!!sources.length && (
        <ul aria-label="What this is about" className="grid grid-cols-1 gap-3">
          {sources.map((source, index) => (
            <Source key={index} source={source} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** The same, to copy. */
function CopiedSuggestion({ reason, sources }: ChatSuggestion) {
  return (
    <>
      <p>{reason}</p>
      {sources.map((source, index) => (
        <blockquote key={index}>
          <p>{source.url ? <a href={source.url}>{sourceName(source)}</a> : sourceName(source)}</p>
          {source.kind === "comment" && source.body && <p>{source.body}</p>}
        </blockquote>
      ))}
    </>
  );
}

const DETAILS_KEY = "agent-factory.chat-details";

/** Whether a chat's details stay listed beside it. They do until they are hidden, in every chat. */
function useDetailsShown() {
  const [shown, setShown] = useState(() => {
    try {
      return localStorage.getItem(DETAILS_KEY) !== "hidden";
    } catch {
      return true;
    }
  });
  const toggle = () => {
    setShown(!shown);
    try {
      localStorage.setItem(DETAILS_KEY, shown ? "hidden" : "shown");
    } catch {
      // It still holds until the page is left.
    }
  };
  return [shown, toggle] as const;
}

/**
 * The conversation ends where the details begin (w-80, 20rem), so its scroll bar stays
 * beside them instead of under them. Its centred column (max-w-3xl, 48rem, and 1.5rem either
 * side) moves back right by as much of that as the room allows, staying centred in the whole
 * width until it would run into the details, and then just clear of them.
 *
 * Only `--rail`, how far the details are open from 0 to 1, is animated. The rest follows from it
 * and the width at that moment: the column never narrows on the way while it has room, and keeps
 * up with a window being resized. A transition on the padding itself would trail behind it.
 */
const chatRoom = (railOpen: boolean) =>
  cn(
    "@container flex min-h-0 min-w-0 flex-1 flex-col pr-[calc(var(--rail)*20rem)] transition-[--rail] duration-300 ease-panel motion-reduce:transition-none",
    STILL,
    railOpen ? "[--rail:1]" : "[--rail:0]",
  );
// The shift it has with the details open (71rem is their width and the column's), in proportion
// to how far they are. Limiting it to the room there is right now instead would spend the whole
// move at the start or the end, as a jump.
const RAIL_SHIFT = "pl-[calc(var(--rail)*clamp(0px,100cqw+var(--rail)*20rem-71rem,20rem))]";

/**
 * A chat on its way, holding the shared chat box where the loaded chat will put it. Its row in
 * the list says whether it has details. Without one, it is taken to, as nearly all do.
 */
export function TaskLoading({
  id,
  panelOpen,
  children,
}: {
  id: string;
  panelOpen: boolean;
  /** The chat box, where it is shared between pages. */
  children?: ReactNode;
}) {
  const task = useListedTask(id);
  const agents = useListedAgents(id);
  const wide = useSideBySide();
  const [detailsShown] = useDetailsShown();
  const detailed = !task || hasTaskDetails(task, agents);
  return (
    <div className="flex h-full min-h-0">
      <div className={chatRoom(wide && !panelOpen && detailsShown && detailed)}>
        <div className={RAIL_SHIFT}>
          {/* Blank to look at, until the chat fades in whole. */}
          <p role="status" className="sr-only">
            Loading task…
          </p>
        </div>
        {children && (
          <div className="mt-auto shrink-0 px-4 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:px-6">
            <div className={RAIL_SHIFT}>
              <div className="mx-auto w-full max-w-3xl">{children}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A chat, from what is known about its task: what it is and how far along, the conversation,
 * which scrolls by itself, and the composer under it. Its details are listed to the right
 * while there is room and no panel has taken it.
 */
export function TaskView({
  task,
  openingFiles,
  context,
  items,
  loading,
  error,
  cancelling,
  onSource,
  onSideChat,
  onAgents,
  onDocument,
  plans,
  onSkill,
  onRequest,
  onLatest,
  onPreviewReady,
  history,
  actions,
  rename,
  menu,
  details,
  panel,
  files,
  changes,
  children,
}: {
  onRequest?: ((link: RequestLink) => void) | undefined;
  onSideChat?: ((id: string) => void) | undefined;
  /** Shows the chat's sub-agents beside it: the one named, or all of them. */
  onAgents?: ((agentId?: string) => void) | undefined;
  /** Shows a document beside the chat, at the version given or the latest. */
  onDocument?: ((id: string, version?: number) => void) | undefined;
  /** Shows the plans of the chat beside it, and says which one waits. */
  plans?: ContextType<typeof ChatPlans> | undefined;
  /** Shows a skill beside the chat, by name. Absent where messages cannot use one. */
  onSkill?: ((name: string) => void) | undefined;
  onSource?: (source: Source) => void;
  task: TaskDto &
    Pick<TaskDetailDto, "parent" | "agents" | "suggestion"> & {
      setupEnvironment?: boolean;
    };
  openingFiles?: MessageFiles;
  context?: AgentContext;
  items: TimelineItem[];
  loading: boolean;
  error: string | null;
  cancelling: boolean;
  /** Scrolls to the newest activity. Absent while it is in view. */
  onLatest?: (() => void) | undefined;
  onPreviewReady?: () => void;
  /** Given the element the conversation scrolls in. */
  history?: ((element: HTMLElement | null) => void) | undefined;
  /** More buttons for the header. */
  actions?: ReactNode;
  /** Lets the title in the header be edited. */
  rename?: Rename | undefined;
  /** More to do with the chat, in its menu. */
  menu?: ReactNode;
  /** More about the task, listed with its details. */
  details?: ReactNode;
  /** The panel beside the chat. While it is open it covers the details. */
  panel?: PanelToggle | undefined;
  /** The files it changed, and the event they are listed under, or "end". */
  files?: { at: number | "end"; list: (arriving: boolean) => ReactNode } | undefined;
  /** What to do next, after the last activity. */
  changes?: ReactNode;
  /** The bar at the bottom. */
  children: ReactNode;
}) {
  const live = !cancelling && !error && isActive(task);
  const [holds, setHolds] = useState(0);
  const [hold] = useState(() => (change: 1 | -1) => setHolds((count) => count + change));
  const held = holds > 0;
  useLayoutEffect(() => {
    if (!held) onPreviewReady?.();
  }, [held, onPreviewReady]);
  const wide = useSideBySide();
  const [detailsShown, toggleDetails] = useDetailsShown();
  // A sub-agent's details open with what it is: its name, and the chat that started it.
  if (task.agent)
    details = (
      <>
        <AgentFacts task={task} />
        {details}
      </>
    );
  // The sub-agents this chat started: its lines name them, its details count them.
  const agents = useMemo(() => knownAgents(task.agents, items), [task.agents, items]);
  const listedAgents = agents.filter((agent) => !agent.archived);
  if (listedAgents.length)
    details = (
      <MainChat value={task.id}>
        <KnownAgents value={agents}>
          {details}
          <AgentsSection agents={listedAgents} onOpen={onAgents && (() => onAgents())} />
        </KnownAgents>
      </MainChat>
    );
  const documents = useMemo(() => knownDocuments(items), [items]);
  if (documents.length)
    details = (
      <>
        {details}
        <DocumentsSection documents={documents} onOpen={onDocument} />
      </>
    );
  // With nothing to list, the details stay out of the way and nothing offers to show them.
  const detailed = hasTaskDetails(task, details);
  const docked = wide && !panel?.open;
  // The details stay where they are under an open panel, which covers them.
  const listed = wide && detailsShown && detailed;
  const railOpen = docked && listed;
  // Blank until all of it is there, then it fades in as one. Only the chat box stays.
  const arrival = loading ? "invisible" : "motion-safe:animate-reveal";
  return (
    <div
      data-slot="task-page"
      aria-busy={loading}
      className="flex h-full min-h-0 w-full min-w-0 flex-col wrap-anywhere [--thread-bg:var(--background)]"
    >
      {loading && (
        <p role="status" className="sr-only">
          Loading activity…
        </p>
      )}
      <TaskSummary
        className={arrival}
        task={task}
        context={live ? context : undefined}
        loading={loading}
        cancelling={cancelling}
        actions={actions}
        rename={rename}
        menu={menu}
        transcript={loading ? undefined : () => chatMarkdown(task, items)}
        rail={{ docked, open: railOpen, onToggle: toggleDetails }}
        panel={panel}
      >
        {details}
      </TaskSummary>

      <div className="flex min-h-0 flex-1">
        <div className={chatRoom(railOpen)}>
          <div
            ref={history}
            data-slot="task-history"
            className={cn(
              "min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-(--thread-bg) [scrollbar-gutter:stable_both-edges] [&_:is(button,a,textarea)]:scroll-mt-8 [&_:is(button,a,textarea)]:scroll-mb-8",
              arrival,
            )}
          >
            <div className={RAIL_SHIFT}>
              <div
                data-slot="task-thread"
                className="mx-auto grid w-full max-w-3xl grid-cols-1 content-start gap-3 px-4 pt-4 pb-5 md:px-6"
              >
                {task.setupEnvironment && (
                  <div className="mx-auto grid max-w-md justify-items-center gap-3 py-5 text-center">
                    <BrandMark className="size-12" />
                    <h2 className="text-base font-medium">Project setup</h2>
                    <p className="text-sm text-muted-foreground">
                      Boxes inspects your repositories and suggests tools and checks. Review the
                      settings before saving them to your project.
                    </p>
                  </div>
                )}
                <OpenSkill value={onSkill ?? null}>
                  <RequesterMessage
                    at={task.createdAt}
                    seq={0}
                    copy={
                      task.prompt && (
                        <>
                          <p>{task.prompt}</p>
                          {task.suggestion && <CopiedSuggestion {...task.suggestion} />}
                        </>
                      )
                    }
                    files={openingFiles}
                    requester={
                      task.agent
                        ? // A sub-agent's request is the brief its chat's agent wrote for it.
                          FROM_MAIN_CHAT
                        : task.startSource === "automatic"
                          ? "MR automation"
                          : task.startSource === "mcp"
                            ? "You via MCP"
                            : undefined
                    }
                  >
                    {!!task.prompt && (
                      <Request
                        text={task.prompt}
                        sent={!task.agent && task.startSource !== "automatic"}
                      />
                    )}
                    {task.suggestion && <SuggestionDetails {...task.suggestion} />}
                  </RequesterMessage>
                  {error && (
                    <Alert variant="destructive">
                      <AlertDescription>{error}</AlertDescription>
                    </Alert>
                  )}
                  {loading ? null : items.length === 0 && !files && !live && !error ? (
                    <p className="text-xs text-muted-foreground">No activity yet.</p>
                  ) : (
                    <OpenSource value={onSource ?? null}>
                      <RevealGrew value={onPreviewReady}>
                        <OpenRequest value={onRequest}>
                          <MainChat value={task.id}>
                            <KnownAgents value={agents}>
                              <OpenAgents value={onAgents ?? null}>
                                <OpenDocument value={onDocument ?? null}>
                                  <HoldEnd value={hold}>
                                    <EndHeld value={held}>
                                      <RatedChat
                                        value={
                                          task.workflow === "conversation" ? task.id : undefined
                                        }
                                      >
                                        <ChatPlans value={plans ?? null}>
                                          <ChangedFiles value={files?.list}>
                                            <Timeline
                                              onSideChat={onSideChat}
                                              items={items}
                                              live={live && !context?.compacting}
                                              files={files?.at}
                                            />
                                          </ChangedFiles>
                                        </ChatPlans>
                                      </RatedChat>
                                    </EndHeld>
                                  </HoldEnd>
                                </OpenDocument>
                              </OpenAgents>
                            </KnownAgents>
                          </MainChat>
                        </OpenRequest>
                      </RevealGrew>
                    </OpenSource>
                  )}
                </OpenSkill>
                {task.error &&
                  !items.some((item) => item.kind === "outcome" && item.text === task.error) && (
                    <Alert variant="destructive">
                      <AlertDescription className="whitespace-pre-wrap">
                        {task.error}
                      </AlertDescription>
                    </Alert>
                  )}
                {/* Flows in under the newest reply once that has been typed out. Its place is
                    there before, so that nothing above it moves for the gap. */}
                <div className="min-w-0">
                  <div hidden={held && !live} className="grid grid-cols-1 gap-3">
                    <RevealGrew value={onPreviewReady}>
                      <EndHeld value={held && !live}>{!loading && changes}</EndHeld>
                    </RevealGrew>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div
            data-slot="task-composer"
            className="relative z-10 shrink-0 bg-(--thread-bg) px-4 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:px-6"
          >
            <div
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute inset-x-0 bottom-full bg-(--thread-bg) mask-[linear-gradient(transparent,black_100%)] motion-safe:transition-[height]",
                onLatest ? "h-12" : "h-5",
              )}
            />
            {onLatest && (
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="absolute bottom-[calc(100%+0.625rem)] left-1/2 -translate-x-1/2 border-input bg-card shadow-md dark:bg-card dark:hover:bg-muted"
                aria-label="Jump to latest"
                title="Jump to latest"
                onClick={onLatest}
              >
                <ArrowDownIcon />
              </Button>
            )}
            <div className={RAIL_SHIFT}>
              <div className="mx-auto w-full max-w-3xl">{children}</div>
            </div>
          </div>
        </div>
        {wide && (
          // Held to the right edge of the room the chat and its panel share, not to the chat:
          // it stays put while a panel opens over it. It starts where it falls, under the bar.
          <aside
            aria-label="Chat details"
            inert={!railOpen}
            data-state={listed ? "open" : "closed"}
            className={cn(
              "absolute right-0 max-h-[calc(100%-3.5rem)] w-80 overflow-y-auto bg-(--thread-bg) px-5 pt-5 pb-8 text-xs transition-opacity duration-200 data-[state=closed]:opacity-0 motion-reduce:transition-none",
              STILL,
              arrival,
            )}
          >
            {!task.projectId && <h2 className="mb-2 text-muted-foreground/80">Details</h2>}
            <TaskDetails task={task}>{details}</TaskDetails>
          </aside>
        )}
      </div>
    </div>
  );
}
