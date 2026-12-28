import { planMarkdown } from "@af/core/api-contract";
import {
  BanIcon,
  BoxIcon,
  BrainIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleXIcon,
  GitBranchIcon,
  MessageCircleIcon,
  ScrollTextIcon,
} from "lucide-react";
import {
  createContext,
  Fragment,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AgentNotice, StartedAgents } from "@/components/agents";
import { Checklist, Elapsed } from "@/components/checklist";
import { DocumentCards } from "@/components/documents";
import { Markdown } from "@/components/markdown";
import { MemoryDetails } from "@/components/memory-details";
import { FROM_MAIN_CHAT, ReplyFooter, RequesterMessage } from "@/components/message";
import { BranchChange, EffortChange, ModelChange } from "@/components/model-change";
import { OlderProposals, OlderSkill } from "@/components/older-proposals";
import { AgentUpdate, OlderRow } from "@/components/older-rows";
import { PlanLine } from "@/components/plan";
import { PublicationStep } from "@/components/publication-step";
import { EndHeld, Reveal, RevealGrew, useHoldEnd } from "@/components/reveal";
import { SentMarkdown, SkillName } from "@/components/sent-text";
import { AnswerSources, CitedAnswer } from "@/components/source-preview";
import {
  ActivityLine,
  Command,
  Disclosure,
  FoldedDraftWarning,
  Row,
  ToolRun,
  Working,
  WorkRun,
  WorkSteps,
} from "@/components/work-rows";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { publishing } from "@/lib/changes";
import { CopiedMarkdown } from "@/lib/copy-message";
import { formatElapsed } from "@/lib/format";
import { useRepoLabel } from "@/lib/repo-label";
import { beginsTurn, filesIndex, threadEntries, type ThreadEntry } from "@/lib/thread";
import type { MessageItem, TimelineItem, UserItem } from "@/lib/timeline";
import { cn, reducedMotion } from "@/lib/utils";

/** Renders the files the chat changed. `arriving`: they came in while it was open. */
export const ChangedFiles = createContext<((arriving: boolean) => ReactNode) | undefined>(
  undefined,
);

/** Apart from the list, which is not drawn again when only these change. */
function Files({ arriving }: { arriving: boolean }) {
  // Set as it comes in, since the list goes on being drawn after that.
  const [entering] = useState(arriving);
  return (
    <li className={cn("grid gap-3 pt-6 pb-1.5", entering && "motion-safe:animate-fold-space")}>
      {useContext(ChangedFiles)?.(entering)}
    </li>
  );
}

/** How long finished work takes to fold. Keep in step with `--animate-fold`. */
export const FOLD_MS = 450;

/**
 * A chat is read from its end, so folding work would pull everything above it down. This keeps
 * the room the work took, as far as the view reaches, so the work moves up instead. The reply
 * fills the room, and what is left of it closes once the turn is over.
 */
function useFoldRoom(folding: boolean, live: boolean) {
  const list = useRef<HTMLOListElement>(null);
  const height = useRef(0);
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      height.current = list.current?.offsetHeight ?? 0;
    });
    if (list.current) observer.observe(list.current);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = list.current;
    const fold = element?.querySelector("[data-folding]");
    const view = element?.closest("[data-slot=task-history]");
    if (!element || !fold || !view) return;
    element.style.transition = "none";
    // The observer may not have run yet: the rows are still at their full height here.
    const taken = Math.max(height.current, element.offsetHeight);
    element.style.minHeight = taken + "px";
    const box = element.getBoundingClientRect();
    const above = fold.getBoundingClientRect().top - box.top;
    const below =
      view.scrollHeight - view.scrollTop - (box.bottom - view.getBoundingClientRect().top);
    const room = above + view.clientHeight - below;
    element.style.minHeight = Math.min(taken, room) + "px";
  }, [folding]);
  useLayoutEffect(() => {
    if (folding || live || !list.current?.style.minHeight) return;
    // By then a reply shorter than the room has been revealed. A longer one has filled it.
    list.current.style.transition = "min-height 500ms ease-in-out 800ms";
    list.current.style.minHeight = "0px";
  }, [folding, live]);
  return list;
}

/** Work folds under its own key: its last row stays the same as the turn completes. */
function entryKey(item: ThreadEntry, previous: ThreadEntry | undefined) {
  if (item.kind === "chatWork") return "chatWork-" + (item.rows.at(-1)?.seq ?? item.seq);
  return (isReply(item, previous) ? "reply" : item.kind) + "-" + item.seq;
}

/** The answer to a turn that did some work first. */
const isReply = (item: ThreadEntry, previous: ThreadEntry | undefined) =>
  item.kind === "message" && previous?.kind === "chatWork" && previous.rows.length > 0;

/** What an entry follows, past what a reply started or wrote between its work and itself. */
function followed(entries: ThreadEntry[], index: number) {
  let at = index - 1;
  while (["agents", "documents", "memory"].includes(entries[at]?.kind ?? "")) at -= 1;
  return entries[at];
}

/** What a fold holds, as it was listed before. */
const foldedRows = (item: ThreadEntry): ThreadEntry[] =>
  item.kind === "chatWork"
    ? [...item.rows, ...(item.checklist ? [item.checklist] : [])]
    : item.kind === "work"
      ? item.items
      : [];

/** Work that finishes while the chat is open folds, a moment before anything that came with it. */
function useFolding(entries: ThreadEntry[], current: ThreadEntry | undefined) {
  const keys = entries.map((item, index) => entryKey(item, followed(entries, index)));
  // What was on screen last. What was there when the chat opened shows at once: only work
  // that finishes while it is open folds, and only what arrives later is revealed.
  const before = useRef<{ newest: number; keys: ReadonlySet<string> }>(undefined);
  const { newest = Infinity, keys: listed } = before.current ?? {};
  const foldingKeys =
    !before.current || reducedMotion()
      ? []
      : keys.filter((key, index) => {
          const rows = foldedRows(entries[index]!).filter((row) => row.kind !== "agent");
          return rows[0] && rows[0].seq <= newest && listed && !listed.has(key);
        });
  const foldId = foldingKeys.join();
  const [doneFolding, setDoneFolding] = useState("");
  const folding = foldId !== "" && foldId !== doneFolding;
  const lastFold = folding ? keys.lastIndexOf(foldingKeys.at(-1)!) : -1;
  useEffect(() => {
    if (!folding) return;
    const timer = setTimeout(() => setDoneFolding(foldId), FOLD_MS);
    return () => clearTimeout(timer);
  }, [folding, foldId]);
  useEffect(() => {
    // Until the work has folded, whatever came with it is still to be shown.
    if (!folding)
      before.current = {
        newest: entries.reduce((last, item) => Math.max(last, item.seq), current?.seq ?? 0),
        keys: new Set(keys),
      };
  });
  const opened = before.current !== undefined;
  return {
    folding,
    rows: entries.map((item, index) => {
      const key = keys[index]!;
      const fresh = opened && (isReply(item, followed(entries, index)) || item.seq > newest);
      return {
        item,
        key,
        /** Arrived after the chat opened. */
        fresh,
        folding: folding && foldingKeys.includes(key),
        // The reply, and anything else new, waits for the work above it to fold.
        waiting: folding && index > lastFold && fresh,
      };
    }),
  };
}

export const Timeline = memo(function Timeline({
  onSideChat,
  items,
  live = false,
  files,
}: {
  onSideChat?: ((id: string) => void) | undefined;
  items: TimelineItem[];
  live?: boolean;
  /** When the files the chat changed were saved, or "end" to list them last. Absent without any. */
  files?: number | "end" | undefined;
}) {
  const { entries, current, thinking, liveFrom, checklist } = threadEntries(items, live);
  const { folding, rows } = useFolding(entries, current);
  // A follow-up can be live while earlier turns are over.
  const turnStart = live ? entries.findLastIndex(beginsTurn) : entries.length;
  const list = useFoldRoom(folding, live);
  useHoldEnd(folding);
  // A list that was there when the chat opened shows at once. One that comes later grows, but only
  // once: it can go and come back when what the agent says turns out not to be its answer.
  const listSeq = checklist?.seq;
  const shownList = useRef(listSeq);
  useEffect(() => {
    if (listSeq !== undefined) shownList.current = listSeq;
  }, [listSeq]);
  const held = useContext(EndHeld);
  const lastReply = entries.findLastIndex((entry) => entry.kind === "message");
  const grew = useContext(RevealGrew);
  // Under the newest answer, they wait until that has been typed out.
  const filesAt = files && filesIndex(entries, files === "end" ? undefined : files, live);
  const listed = filesAt !== undefined && !(held && filesAt === entries.length && !live);
  const opened = useRef(false);
  useEffect(() => {
    opened.current = true;
  }, []);
  const changed = listed && <Files key={"files-" + files} arriving={opened.current} />;
  useLayoutEffect(() => {
    if (!folding) grew?.();
  }, [folding, grew]);
  return (
    <ol ref={list} aria-label="Activity" className="animate-reveal">
      {filesAt === 0 && changed}
      {rows.flatMap(({ item, key, waiting, ...shown }, index) => {
        const after = filesAt === index + 1 && changed;
        if (waiting) return after;
        // The link to what a reply pushed comes in under the whole of it.
        if (item.kind === "publication" && index > lastReply)
          if (held || (live && item.receipt.answer && index >= turnStart)) return after;
        const next = entries[index + 1];
        return [
          <Item
            key={key}
            onSideChat={onSideChat}
            item={item}
            previous={entries[index - 1]}
            live={
              live &&
              (item.kind === "tools" || item.kind === "agents" || item.kind === "documents"
                ? index >= liveFrom
                : index === entries.length - 1)
            }
            {...shown}
            settled={index < turnStart}
            unfinished={next?.kind === "publication" && publishing(next.receipt)}
          />,
          after,
        ];
      })}
      {checklist && (
        <li key={"checklist-" + checklist.seq} className="py-1.5">
          <Checklist
            checklist={checklist.checklist}
            state={live ? "working" : "paused"}
            arriving={checklist.seq !== shownList.current}
          />
        </li>
      )}
      {live && !folding && (thinking || checklist || current) && (
        // One line for whatever the agent is at, so that nothing above it moves as tools come and go.
        <li className="py-1">
          <Working rows={current ? (current.rows ?? current.tools) : []}>
            {checklist && <Elapsed since={checklist.since} />}
          </Working>
        </li>
      )}
    </ol>
  );
});

function Rows({ items, folded }: { items: ThreadEntry[]; folded?: boolean }) {
  return (
    <ol>
      {items.map((entry, index) => (
        <Item
          key={entry.kind + "-" + entry.seq}
          item={entry}
          previous={items[index - 1]}
          folded={folded}
        />
      ))}
    </ol>
  );
}

function Item({
  onSideChat,
  item,
  previous,
  live = false,
  fresh = false,
  folded = false,
  folding = false,
  settled = false,
  unfinished = false,
}: {
  onSideChat?: ((id: string) => void) | undefined;
  item: ThreadEntry;
  previous: ThreadEntry | undefined;
  live?: boolean;
  /** Its text is revealed from the start. */
  fresh?: boolean;
  /** Inside finished work rather than directly in the conversation. */
  folded?: boolean | undefined;
  /** Finished work that was just on screen: its rows slide up into the line that sums it up. */
  folding?: boolean;
  /** Its turn is over, so a reply that was cut short will not grow any more. */
  settled?: boolean;
  /** What it changed is still being published, so the answer does not look like the end yet. */
  unfinished?: boolean;
}) {
  const sameMinute =
    previous &&
    Math.floor(Date.parse(previous.at) / 60_000) === Math.floor(Date.parse(item.at) / 60_000);
  const at = sameMinute ? undefined : item.at;

  switch (item.kind) {
    case "user":
      return <Sent item={item} onSideChat={onSideChat} />;
    case "branchSwitch":
      return (
        <li>
          <BranchChange {...item} />
        </li>
      );
    case "message":
      return <Said item={item} fresh={fresh} ended={settled} unfinished={unfinished} />;
    case "chatWork":
    case "work":
      return <FinishedWork item={item} folding={folding} />;
    case "tools":
      if (item.rows) return <WorkRun rows={item.rows} live={live} folded={folded} />;
      return (
        <Row>
          <ToolRun tools={item.tools} live={live} />
        </Row>
      );
    case "execution":
      return <Command item={item} folded={folded} />;
    case "checklist":
      return (
        <Row>
          <Checklist checklist={item.checklist} state="over" />
        </Row>
      );
    case "agent":
      // A boundary for timing and grouping tools across passes.
      return null;
    case "agents":
      return (
        <Row className="py-0.5">
          <StartedAgents agents={item.agents} live={live} />
        </Row>
      );
    case "agentMessage":
      // That a sub-agent's turn ended is said by the line where it was started.
      if (item.report) return null;
      return (
        <Row className="py-0">
          <AgentNotice item={item} />
        </Row>
      );
    case "skill":
      return (
        <Row className="py-0.5">
          <p className="flex min-w-0 items-start gap-2 py-1 text-xs text-muted-foreground">
            <ScrollTextIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 wrap-anywhere">
              Used {item.names.length === 1 ? "skill" : "skills"}:{" "}
              {item.names.map((name, index) => (
                <Fragment key={name}>
                  {index > 0 && ", "}
                  <SkillName name={name} />
                </Fragment>
              ))}
            </span>
          </p>
        </Row>
      );
    case "memory":
      return (
        <Row className="py-0.5">
          <ActivityLine
            icon={BrainIcon}
            label={item.update ? "Memory updated" : "Updating memory"}
            live={!item.update}
          >
            {item.update && <MemoryDetails update={item.update} />}
          </ActivityLine>
        </Row>
      );
    case "documents":
      return (
        <Row>
          <DocumentCards documents={item.documents} live={live} />
        </Row>
      );
    case "publication":
      return (
        <Row>
          <PublicationStep receipt={item.receipt} />
        </Row>
      );
    case "setup":
      return (
        <Row>
          <ActivityLine
            icon={BoxIcon}
            label="Workspace setup"
            warning={
              item.items.some((entry) => entry.kind === "log" && setupIssue(entry.text))
                ? "Setup issue"
                : undefined
            }
          >
            <Rows items={item.items} />
          </ActivityLine>
        </Row>
      );
    case "repo":
      return (
        <Row at={at}>
          <p className="flex items-center gap-1.5 text-xs" title={item.reason}>
            <GitBranchIcon className="size-3.5 text-muted-foreground" />
            <RepoName path={item.target} />
          </p>
        </Row>
      );
    case "log":
      return (
        <Row at={at}>
          <Log text={item.text} />
        </Row>
      );
    case "outcome":
      // An older task's outcome is its answer, where work came before it.
      if (item.outcome === "completed" && item.text && previous?.kind === "work")
        return (
          <Row className="group/message" seq={item.seq}>
            <Reveal
              text={item.text}
              fromStart={fresh}
              after={<ReplyFooter at={item.at} text={item.text} />}
            >
              {(text) => <Markdown text={text} className="text-[0.9375rem]/relaxed" />}
            </Reveal>
          </Row>
        );
      return (
        <Row at={at} className="mt-2 border-t pt-3" seq={item.seq}>
          <p className="flex items-center gap-1.5 text-xs font-semibold capitalize">
            {OUTCOME_ICON[item.outcome]}
            {item.outcome}
          </p>
          {item.text && <Markdown text={item.text} className="text-[0.9375rem]/relaxed" />}
        </Row>
      );
    default:
      return <OlderRow item={item} at={at} />;
  }
}

const OUTCOME_ICON = {
  completed: <CircleCheckIcon className="size-4 text-positive" />,
  cancelled: <BanIcon className="size-4 text-muted-foreground" />,
  failed: <CircleXIcon className="size-4 text-negative" />,
};

/** What the reader sent, or something wrote in their place. */
function Sent({
  item,
  onSideChat,
}: {
  item: UserItem;
  onSideChat: ((id: string) => void) | undefined;
}) {
  const { text, automatic, fromParent, sideChatId, files, modelChange, effortChange } = item;
  return (
    <li>
      {modelChange && <ModelChange {...modelChange} />}
      {effortChange && <EffortChange {...effortChange} />}
      <RequesterMessage
        at={item.at}
        seq={item.seq}
        copy={text && <CopiedMarkdown text={text} />}
        files={files}
        requester={automatic ? "MR automation" : fromParent ? FROM_MAIN_CHAT : undefined}
      >
        {sideChatId && onSideChat && (
          <button
            type="button"
            onClick={() => onSideChat(sideChatId)}
            className="mb-2 flex w-fit items-center gap-1.5 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring"
          >
            <MessageCircleIcon aria-hidden="true" className="size-3.5" />
            From side chat
          </button>
        )}
        {!!text &&
          (automatic || fromParent ? <Markdown text={text} /> : <SentMarkdown text={text} />)}
      </RequesterMessage>
    </li>
  );
}

/** What the agent said: an answer, a word along the way, or an older task's update. */
function Said({
  item,
  fresh,
  ended,
  unfinished,
}: {
  item: MessageItem;
  fresh: boolean;
  ended: boolean;
  unfinished: boolean;
}) {
  const { completion, conversation, note, submission } = item;
  // The plan says all there is to say.
  if (completion?.plan)
    return (
      <Row className="group/message py-2" seq={completion.seq}>
        <PlanLine plan={completion.plan} seq={completion.seq} />
        <ReplyFooter {...completion} text={planMarkdown(completion.plan)} />
      </Row>
    );
  const after = (
    <>
      {completion?.pluginActions && <OlderProposals {...completion.pluginActions} />}
      {completion?.skillDraft && <OlderSkill {...completion.skillDraft} />}
      {!unfinished && (completion || (ended && conversation && !note)) && (
        <ReplyFooter {...(completion ?? item)} text={item.text} />
      )}
    </>
  );
  return (
    <Row className="group/message py-2" seq={(completion ?? item).seq}>
      <Reveal text={item.text} fromStart={fresh} after={after}>
        {(text) =>
          completion ? (
            <CitedAnswer {...completion} text={text} />
          ) : conversation ? (
            <Markdown text={text} className="text-[0.9375rem]/relaxed" />
          ) : (
            text && <AgentUpdate text={text} submission={submission} />
          )
        }
      </Reveal>
    </Row>
  );
}

/** Work that is over, as one line with everything it did under it. */
function FinishedWork({
  item,
  folding,
}: {
  item: Extract<ThreadEntry, { kind: "chatWork" | "work" }>;
  folding: boolean;
}) {
  if (item.kind === "work" && item.items.every((entry) => entry.kind === "agent")) return null;
  const commands =
    item.kind === "chatWork"
      ? item.commands
      : item.items.filter((entry) => entry.kind === "execution");
  let details: ReactNode;
  if (item.kind === "work")
    details = (
      <div className="pt-2">
        <Rows items={item.items} folded />
      </div>
    );
  else
    details = (
      <div className="pb-2">
        {item.rows.some((row) => row.kind === "message" && row.note) ? (
          // It said what it was doing: the work reads in the order it happened.
          <Rows items={foldedRows(item)} folded />
        ) : (
          <>
            {item.narration && (
              <Markdown text={item.narration} className="py-1 text-[0.9375rem]/relaxed" />
            )}
            {item.tools.length > 0 && <ToolRun tools={item.tools} />}
            {commands.length > 0 && (
              <div className="py-1.5">
                <WorkSteps rows={commands} />
              </div>
            )}
            {item.checklist && (
              <div className="py-1.5">
                <Checklist checklist={item.checklist.checklist} state="over" />
              </div>
            )}
          </>
        )}
        <AnswerSources seq={item.seq} citations={item.citations} />
      </div>
    );
  return (
    <li data-folding={folding || undefined} className={cn("py-2", folding && "animate-fold-space")}>
      <Collapsible>
        <div className={cn(folding && "grid animate-unfold *:min-h-0 *:overflow-hidden")}>
          <div>
            <CollapsibleTrigger className="items-center gap-1 py-1 text-sm text-muted-foreground hover:text-foreground">
              Worked for{" "}
              {formatElapsed(item.kind === "chatWork" ? item.seconds * 1000 : item.durationMs)}
              <ChevronRightIcon className="size-4 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90" />
            </CollapsibleTrigger>
          </div>
        </div>
        <CollapsibleContent>{details}</CollapsibleContent>
      </Collapsible>
      {folding && (
        <div aria-hidden="true" inert className="grid animate-fold">
          {/* Held by its end, so the rows leave through the top. */}
          <div className="flex min-h-0 flex-col justify-end overflow-hidden">
            <Rows items={foldedRows(item)} />
          </div>
        </div>
      )}
      <FoldedDraftWarning commands={commands} />
    </li>
  );
}

function setupIssue(text: string) {
  if (/^Environment: .*could not be used/.test(text)) return "Sandbox image unavailable";
  return /^Setup command failed(?: \(exit -?\d+\))?/.exec(text)?.[0];
}

function Log({ text }: { text: string }) {
  const issue = setupIssue(text);
  if (!issue)
    return <Markdown text={text} className="line-clamp-3 text-xs text-muted-foreground" />;
  const reason = /^Error: (.+)$/m.exec(text)?.[1];
  return (
    <Disclosure
      className="text-xs font-medium text-negative"
      summary={
        <span className="wrap-anywhere">
          {issue}
          {reason && ` · ${reason}`}
        </span>
      }
    >
      <pre className="mt-1.5 bg-muted p-2.5 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap wrap-anywhere">
        {text}
      </pre>
    </Disclosure>
  );
}

function RepoName({ path }: { path: string }) {
  const short = useRepoLabel()(path);
  return (
    <span className="font-medium" title={short === path ? undefined : path}>
      {short}
    </span>
  );
}
