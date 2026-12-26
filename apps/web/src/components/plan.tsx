/** Plan mode: its switch, the line and the page a plan has, and what decides on one. */
import { planMarkdown, type Plan } from "@af/core/api-contract";
import { ChevronRightIcon, CopyIcon, ListChecksIcon, LoaderIcon, XIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { ComposerForm, type ComposerConfig } from "@/components/composer-dock";
import { MarkdownPage } from "@/components/documents";
import { suggestionKeys, useSuggestionShortcut } from "@/components/next-step";
import { Button } from "@/components/ui/button";
import { CopiedMarkdown, copyFormatted } from "@/lib/copy-message";
import type { SlashCommand } from "@/lib/commands";
import type { ProposedPlan } from "@/lib/plans";

/** `/plan` alone switches plan mode. With words after it, it asks for a plan of those. */
export const planCommand = (
  planning: boolean,
  onChange: (planning: boolean) => void,
): SlashCommand => ({
  name: "/plan",
  label: planning ? "Turn off plan mode" : "Plan before changing anything",
  takesWords: true,
  on: planning,
  keywords: ["mode", "read-only", "approve"],
  icon: ListChecksIcon,
  run: () => onChange(!planning),
});

/** Says under the chat box that plan mode is on, and turns it off. */
export function PlanMode({ disabled, onOff }: { disabled?: boolean; onOff: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      aria-pressed="true"
      title="Plan mode is on: nothing changes until you accept a plan. Click to turn it off."
      disabled={disabled}
      className="h-7 gap-1.5 bg-foreground/5 px-2 text-xs font-normal hover:bg-foreground/10 dark:hover:bg-foreground/10"
      onClick={onOff}
    >
      Plan
      <XIcon className="size-3.5" />
    </Button>
  );
}

/** What the conversation knows of the chat's plans. Null where there is no panel to read one in. */
export const ChatPlans = createContext<{
  onOpen: (seq: number) => void;
  /** The one that waits for a decision. */
  waiting: number | undefined;
} | null>(null);

/** A plan in the conversation, which opens beside it. */
export function PlanLine({ plan, seq }: { plan: Plan; seq: number }) {
  const plans = useContext(ChatPlans);
  const label = <span className="min-w-0 truncate">Proposed plan “{plan.title}”</span>;
  const style = "flex max-w-full min-w-0 items-center gap-1.5 py-1 text-sm text-muted-foreground";
  return (
    <div className="grid min-w-0 grid-cols-1 justify-items-start gap-1">
      {plans ? (
        <button
          type="button"
          title={plan.title}
          onClick={() => plans.onOpen(seq)}
          className={
            style +
            " cursor-pointer outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
          }
        >
          {label}
          <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
        </button>
      ) : (
        <div className={style}>{label}</div>
      )}
      {plans?.waiting === seq && (
        <p role="status" className="flex items-center gap-2 py-1 text-xs font-medium text-warning">
          <span
            aria-hidden="true"
            className="size-1.75 rounded-full bg-yellow-500 dark:bg-warning"
          />
          Needs your input
        </p>
      )}
    </div>
  );
}

/** A plan beside the chat, as a page to read. */
export function PlanPanel({
  plan,
  latest,
  waiting,
  onLatest,
}: {
  plan: ProposedPlan;
  /** It is the last one the agent proposed. */
  latest: boolean;
  waiting: boolean;
  onLatest: () => void;
}) {
  const text = planMarkdown(plan);
  const state = () => {
    if (waiting) return "Ready for review";
    if (plan.approved) return "Accepted";
    return latest ? "Not accepted" : "Earlier plan";
  };
  return (
    <article aria-label={plan.title} className="flex h-full flex-col text-sm">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-input pr-2 pl-3 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">{state()}</span>
        {!latest && (
          <Button type="button" variant="ghost" size="sm" onClick={onLatest}>
            Show latest
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Copy plan"
          title="Copy plan"
          className="ml-auto"
          onClick={() => void copyFormatted(<CopiedMarkdown text={text} />, "Plan")}
        >
          <CopyIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <MarkdownPage key={plan.seq} text={text} />
      </div>
    </article>
  );
}

/** Whether something is being typed in the chat box as the card takes its place. */
const typingInBox = () =>
  typeof document !== "undefined" && !!document.activeElement?.closest("form[data-chat-box]");

/**
 * Stands in place of the chat box while a plan waits: go ahead with it, turn it down or say what
 * should change. What was typed before it came is kept, and is where a change starts from.
 */
export function PlanApproval({
  plan,
  sending,
  busy = false,
  onOpen,
  onAccept,
  onReject,
  revision,
  canRevise,
}: {
  plan: Plan;
  /** The answer on its way. */
  sending?: "accept" | "reject" | "revise" | undefined;
  /** Nothing can be said now. */
  busy?: boolean;
  onOpen?: (() => void) | undefined;
  onAccept: () => void;
  onReject: () => void;
  /** The box to say in what should change. */
  revision: Pick<
    ComposerConfig,
    "value" | "onChange" | "onSend" | "files" | "attachments" | "plugins" | "dictated"
  >;
  canRevise: boolean;
}) {
  const id = useId();
  const accept = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [revising, setRevising] = useState(() => !!revision.value && typingInBox());
  /** The box was open, so the buttons take the focus back from it. */
  const [returned, setReturned] = useState(false);
  const waits = busy || !!sending;
  useSuggestionShortcut(accept, !revising && !waits, card);
  const revise = () => {
    setRevising(true);
    setReturned(true);
  };
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    const { target } = event;
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.repeat ||
      revising ||
      waits ||
      !card.current ||
      // The panel covers the chat.
      card.current.closest("[inert]") ||
      (target !== document.body && !(target instanceof Node && card.current.contains(target)))
    )
      return;
    event.preventDefault();
    revise();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onEscape(event);
    document.addEventListener("keydown", listen, true);
    return () => document.removeEventListener("keydown", listen, true);
  }, []);
  const spinner = (which: typeof sending) =>
    sending === which && <LoaderIcon className="animate-spin" />;
  const wide = "@md:flex-none @md:min-w-24 h-8 flex-1 basis-full @md:basis-auto";
  return (
    <div
      ref={card}
      role="group"
      aria-labelledby={id + "-title"}
      aria-describedby={id + "-plan"}
      className="@container min-w-0 animate-reveal border border-input bg-card text-sm text-card-foreground shadow-md shadow-black/5"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 bg-muted px-3.5 py-3">
        <h2 id={id + "-title"} className="col-span-full font-medium">
          The agent proposed a plan
        </h2>
        <p id={id + "-plan"} className="wrap-anywhere text-muted-foreground">
          {plan.title}
        </p>
        {onOpen && (
          <Button
            type="button"
            variant="link"
            className="h-auto px-0 text-sm font-normal text-foreground underline"
            onClick={onOpen}
          >
            Open plan
          </Button>
        )}
      </div>
      <div className="grid grid-cols-1 gap-2.5 p-3">
        {revising ? (
          <>
            <ComposerForm
              {...revision}
              id={id}
              name="Revise the plan"
              label="Plan feedback"
              placeholder="What should change?"
              focusKey={id}
              readOnly={waits}
              onCancelEdit={() => setRevising(false)}
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                className={wide}
                disabled={waits}
                aria-keyshortcuts="Escape"
                onClick={() => setRevising(false)}
              >
                Back
              </Button>
              <Button
                type="submit"
                form={id}
                className={wide}
                disabled={waits || !canRevise}
                title={canRevise ? undefined : "Say what should change."}
              >
                {spinner("revise")} Revise
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className={wide}
              disabled={waits}
              onClick={onReject}
            >
              {spinner("reject")} Reject
            </Button>
            <Button
              type="button"
              variant="secondary"
              className={wide}
              disabled={waits}
              autoFocus={returned}
              aria-keyshortcuts="Escape"
              title="Say what should change (Esc)"
              onClick={revise}
            >
              Revise…
            </Button>
            <Button
              ref={accept}
              type="button"
              className={wide}
              disabled={waits}
              aria-keyshortcuts="Meta+Enter Control+Enter"
              title={`Turn off plan mode and start on it (${suggestionKeys()})`}
              onClick={onAccept}
            >
              {spinner("accept")} Accept
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
