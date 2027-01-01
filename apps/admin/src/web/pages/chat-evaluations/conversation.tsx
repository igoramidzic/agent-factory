import {
  ArrowDownIcon,
  ChevronRightIcon,
  MessageCircleQuestionIcon,
  PaperclipIcon,
  WrenchIcon,
} from "lucide-react";
import { memo, useMemo, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { Link } from "react-router";
import { modelName } from "@af/core/model-name";
import { TEXT_LINK } from "@/components/code";
import { Markdown } from "@/components/markdown";
import { Panel } from "@/components/page";
import { State } from "@/components/state";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { doingNow, doingOf, type Doing, type Role } from "@/lib/chat-evaluations/doing";
import {
  blocksOf,
  gistOf,
  wordsIn,
  writerOf,
  type AnswerMoment,
  type Block,
  type CallMoment,
  type PersonMoment,
  type StepMoment,
} from "@/lib/chat-evaluations/moments";
import { tallyOf, type Rated } from "@/lib/chat-evaluations/rated";
import { tryWord } from "@/lib/chat-evaluations/words";
import { count, formatDuration, formatRunning } from "@/lib/format";
import { useNow } from "@/lib/now";
import { cn } from "@/lib/utils";
import { Code } from "./afterwards";
import { useArrivals } from "./arrivals";
import { Pulse, ROLES } from "./cast";
import { placeOf, type Shown, type Trial } from "./trial-parts";

/** What somebody can press under an answer. */
const OFFERS: Record<string, string> = {
  publish: "a merge request",
  connect: "a connection to a plugin",
  repository: "a repository to choose",
  proposal: "something to confirm",
  plan: "a plan to approve",
};

const AGENT = new Set<string>(["work", "writing", "answer"] satisfies Block["kind"][]);
const turnOf = (block: Block): number =>
  block.kind === "work" ? block.items[0]!.turn : block.kind === "topic" ? 0 : block.turn;
/** An answer takes the place of what was being written, so it does not come in a second time. */
const keyOf = (block: Block) =>
  block.kind === "writing" || block.kind === "answer" ? `reply ${block.turn}` : block.id;
/** How something comes in. Null: it was there before. */
const arriving = (order: number | null) => ({
  className: order === null ? undefined : "motion-safe:animate-arrive",
  style: order ? ({ animationDelay: `${70 * order}ms` } satisfies CSSProperties) : undefined,
});

/** All that was said and done, as somebody in the chat would see it, also while it goes on. */
export function Conversation({
  trial,
  remarks,
  shown,
  end,
  follow,
  rated,
  grades,
  onGo,
}: {
  trial: Trial;
  /** What the judge says about each place. */
  remarks: Map<string, Rated[]>;
  shown: Shown | null;
  end: RefObject<HTMLDivElement | null>;
  /** Null: the page shows the newest already, or nothing new comes. */
  follow: (() => void) | null;
  rated: Rated[];
  /** The address of what the judge and the test make of it. Null: there is nothing. */
  grades: string | null;
  onGo: (shown: Shown) => void;
}) {
  const { moments, told, status, evaluation, test } = trial;
  const blocks = useMemo(() => blocksOf(moments), [moments]);
  const orderOf = useArrivals(
    blocks.flatMap((block) => [
      keyOf(block),
      ...(block.kind === "work" ? block.items.map(({ id }) => id) : []),
    ]),
  );
  const now = status === "running" ? doingNow(moments) : null;
  const doing = now?.who === "judge" ? { who: now.who, ...doingOf("judge", trial, rated) } : now;
  const under = (id: string) => <Remarks about={remarks.get(id) ?? []} onGo={onGo} />;
  return (
    <section className="mx-auto grid w-full max-w-4xl grid-cols-[minmax(0,1fr)] gap-3">
      <h2 className="sr-only">What was said and done</h2>
      {!told && moments.length > 0 && (
        <p className="text-muted-foreground">
          Nobody kept the agent’s notes, the times and who wrote what when this chat was held. Newer
          ones have them.
        </p>
      )}
      <Panel className="relative">
        <ol className="grid grid-cols-[minmax(0,1fr)] gap-5 p-4 md:p-6">
          {blocks.map((block, index) => (
            <li
              key={keyOf(block)}
              id={placeOf(block.id)}
              style={arriving(orderOf(keyOf(block))).style}
              className={cn(
                "grid scroll-m-24 grid-cols-[minmax(0,1fr)]",
                block.kind === "person" && !block.leaves && "[--arrive-from:1rem]",
                AGENT.has(block.kind) && "[--arrive-from:-1rem]",
                arriving(orderOf(keyOf(block))).className,
              )}
            >
              {block.kind === "topic" && <Topic {...block} topics={test.topics} />}
              {block.kind === "person" && (
                <Said moment={block} model={told ? evaluation.person : null} told={told}>
                  {under(block.id)}
                </Said>
              )}
              {/* All that it does for one message is under its name once. */}
              {AGENT.has(block.kind) && !AGENT.has(blocks[index - 1]?.kind ?? "") && (
                <div className="pb-2">
                  <Header
                    role="agent"
                    model={writerOf(moments, turnOf(block)) ?? evaluation.model}
                  />
                </div>
              )}
              {block.kind === "work" && (
                <Work items={block.items} remarks={under} shown={shown} orderOf={orderOf} />
              )}
              {block.kind === "writing" && (
                // Each part fades in as it begins.
                <Markdown
                  text={block.text}
                  className="max-w-3xl opacity-80 motion-safe:*:animate-reveal"
                />
              )}
              {block.kind === "answer" && <Answer moment={block}>{under(block.id)}</Answer>}
            </li>
          ))}
          {status === "running" && (
            <Now key={doing?.who} doing={doing} grades={doing?.who === "judge" ? grades : null} />
          )}
          {status === "done" && grades && <Outcome trial={trial} rated={rated} grades={grades} />}
        </ol>
        <div ref={end} />
        {follow && (
          <div className="pointer-events-none sticky bottom-4 flex justify-center pb-4">
            <Button className="pointer-events-auto shadow-md" onClick={follow}>
              <ArrowDownIcon />
              Follow the chat
            </Button>
          </div>
        )}
      </Panel>
    </section>
  );
}

const ToGrades = ({ grades }: { grades: string }) => (
  <Link to={grades} className={TEXT_LINK}>
    See the grades
  </Link>
);

/** What goes on right now, on the side where the next thing will stand. */
function Now({ doing, grades }: { doing: (Doing & { who: Role }) | null; grades: string | null }) {
  const now = useNow();
  return (
    <li
      className={cn(
        "flex flex-wrap items-center gap-2 text-muted-foreground motion-safe:animate-reveal",
        doing?.who === "person" && "justify-self-end",
      )}
    >
      {doing?.busy === false ? null : <Dots />}
      <span key={doing?.text} className="motion-safe:animate-reveal">
        {doing ? `${ROLES[doing.who].name}: ${doing.text}` : "The app of this chat starts"}
        {doing?.since && (
          <span className="tabular-nums"> {formatRunning(Math.max(0, now - doing.since))}</span>
        )}
      </span>
      {grades && <ToGrades grades={grades} />}
    </li>
  );
}

/** Somebody is about to say something. */
const Dots = () => (
  <span aria-hidden="true" className="flex shrink-0 gap-1 bg-muted px-2.5 py-2">
    {[0, 1, 2].map((index) => (
      <span
        key={index}
        className="size-1.5 animate-breathe rounded-full bg-foreground [animation-duration:1.2s] motion-reduce:animate-none"
        style={{ animationDelay: `${200 * index}ms` }}
      />
    ))}
  </span>
);

/** How it came out, at its end. */
function Outcome({ trial, rated, grades }: { trial: Trial; rated: Rated[]; grades: string }) {
  const unclear = rated.filter(({ verdict }) => verdict === "unclear").length;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-5 motion-safe:animate-reveal">
      <State word={{ ...tryWord({ ...trial, unclear }), text: undefined }} />
      {rated.length > 0 && <span className="text-muted-foreground">{tallyOf(rated)}</span>}
      <ToGrades grades={grades} />
    </li>
  );
}

function Topic({
  topic,
  became,
  topics,
}: Extract<Block, { kind: "topic" }> & { topics: string[] }) {
  const told = topics[topic - 1];
  return (
    <div className={cn("grid gap-0.5", topic > 1 && "border-t pt-5")}>
      <p className="flex flex-wrap justify-between gap-x-4 font-medium">
        Topic {topic} of {topics.length}
        {became === "settled" && (
          <span className="font-normal text-muted-foreground">They got it.</span>
        )}
      </p>
      {told && (
        <p className="max-w-3xl text-muted-foreground">
          They were told: {told}
          {became === "givenUp" && (
            <span className="block text-warning">They went on without having got it.</span>
          )}
        </p>
      )}
    </div>
  );
}

const Header = ({
  role,
  model,
  children,
}: {
  role: Role;
  model: string | null;
  children?: ReactNode;
}) => {
  const { name, icon: Icon } = ROLES[role];
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      <span className="font-medium text-foreground">{name}</span>{" "}
      {model && <span title={model}>{modelName(model)}</span>} {children}
    </p>
  );
};

function Said({
  moment: { text, by, presses, files = [], leaves, before, seconds },
  model,
  told,
  children,
}: {
  moment: PersonMoment;
  model: string | null;
  told: boolean;
  children: ReactNode;
}) {
  if (leaves)
    return (
      <p className="border-t pt-5 text-muted-foreground">
        {before === "givenUp"
          ? "The person leaves, without having got all they wanted."
          : "The person has what they wanted, and leaves."}
      </p>
    );
  return (
    <div className="grid max-w-[85%] justify-items-end gap-1.5 justify-self-end">
      <Header role="person" model={by === "model" ? model : null}>
        {told && by === "test" && <span>in words of the test</span>}
        {told && by === "model" && seconds !== null && seconds >= 1 && (
          <span>after {formatDuration(1000 * seconds)}</span>
        )}
      </Header>
      <div className="grid gap-2 bg-foreground px-3.5 py-2.5 leading-relaxed text-background">
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
          {presses === "plan"
            ? "Approved the plan with its button."
            : text || "Chose what the app suggested."}
        </p>
        {files.map((name) => (
          <p key={name} className="flex items-center gap-1.5 opacity-80">
            <PaperclipIcon aria-hidden="true" className="size-4 shrink-0" />
            {name}
          </p>
        ))}
      </div>
      {children}
    </div>
  );
}

function Answer({
  moment: { text, error, cites, offers, took },
  children,
}: {
  moment: AnswerMoment;
  children: ReactNode;
}) {
  const more = [
    `Answered after ${formatDuration(1000 * took)}`,
    ...offers.map((offer) => `Offers ${OFFERS[offer] ?? offer}`),
    ...(cites.length ? [`Cites ${cites.join(", ")}`] : []),
  ];
  return (
    <div className="grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-2">
      {text ? <Markdown text={text} /> : <p className="text-muted-foreground">Gave no answer.</p>}
      {error && <p className="text-negative">{error}</p>}
      <p className="text-muted-foreground [overflow-wrap:anywhere]">{more.join(" · ")}</p>
      {children}
    </div>
  );
}

/** What the judge says about this place. */
const Remarks = ({ about, onGo }: { about: Rated[]; onGo: (shown: Shown) => void }) =>
  about.length > 0 && (
    <ul aria-label="What the judge says about it" className="grid gap-1 border-l-2 pl-3">
      {about.map(({ text, word }) => (
        <li key={text} className="motion-safe:animate-reveal">
          <button
            type="button"
            className="cursor-pointer text-left outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
            onClick={() => onGo({ id: text })}
          >
            <State word={word}>
              <span className="text-muted-foreground">{word.label}:</span> {text}
            </State>
          </button>
        </li>
      ))}
    </ul>
  );

/** Notes and calls on the way to an answer. */
function Work({
  items,
  remarks,
  shown,
  orderOf,
}: {
  items: (StepMoment | CallMoment)[];
  remarks: (id: string) => ReactNode;
  shown: Shown | null;
  orderOf: (id: string) => number | null;
}) {
  const calls = items.filter(({ kind }) => kind === "call").length;
  return (
    <div
      role="group"
      aria-label={calls ? count(calls, "call") : "Notes"}
      className="grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-1 border-l-2 pl-3"
    >
      {items.map((item) => (
        <div
          key={item.id}
          id={placeOf(item.id)}
          style={arriving(orderOf(item.id)).style}
          className={cn(
            "grid scroll-m-24 grid-cols-[minmax(0,1fr)] gap-1",
            arriving(orderOf(item.id)).className,
            item.agent && "ml-5",
          )}
        >
          {item.kind === "call" ? (
            <Call call={item} shown={shown?.id === item.id ? shown : null} />
          ) : (
            <Step step={item} />
          )}
          {remarks(item.id)}
        </div>
      ))}
    </div>
  );
}

function Step({ step }: { step: StepMoment }) {
  const { text, model, agent, check, failure, seconds } = step;
  if (failure)
    return (
      <p className="text-negative">
        {modelName(model)} gave {agent ?? "the agent"} no answer: {failure}
      </p>
    );
  if (check)
    return (
      <p className="flex items-start gap-1.5 text-muted-foreground">
        <MessageCircleQuestionIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>
          The app asked {modelName(model)}: {check}
          {seconds !== null && ` (${formatDuration(1000 * seconds)})`}
        </span>
      </p>
    );
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1 py-1">
      {agent && (
        <p className="text-muted-foreground">
          <span className="font-medium text-foreground">{agent}</span> {modelName(model)}
        </p>
      )}
      <Markdown text={text} className="text-muted-foreground" />
    </div>
  );
}

const Call = memo(({ call, shown }: { call: CallMoment; shown: Shown | null }) => {
  const { tool, input, output, failed, agent, seconds } = call;
  const [chosen, setChosen] = useState<{ open: boolean; after: Shown | null }>();
  // Whoever is led to it wants to see what is in it.
  const open = chosen && (!shown || chosen.after === shown) ? chosen.open : !!shown;
  const gist = gistOf(input).replaceAll(/\s+/g, " ").slice(0, 200);
  return (
    <Collapsible open={open} onOpenChange={(open) => setChosen({ open, after: shown })}>
      <CollapsibleTrigger className="w-full min-w-0 items-center gap-1.5 py-0.5 hover:bg-muted/60">
        <ChevronRightIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
        />
        <WrenchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-mono text-[0.8125rem]">{tool}</span>{" "}
        {agent && <span className="shrink-0 text-muted-foreground">by {agent}</span>}{" "}
        {failed && <span className="shrink-0 text-negative">failed</span>}{" "}
        <span title={gist} className="min-w-0 truncate text-muted-foreground">
          {gist}
        </span>
        <span className="ml-auto shrink-0 pl-2 text-muted-foreground tabular-nums">
          {seconds === null ? (
            <span className="flex items-center gap-1.5">
              <Pulse /> runs
            </span>
          ) : (
            seconds > 0 && formatDuration(1000 * seconds)
          )}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2 py-2 pl-5.5">
          <Given input={input} />
          {seconds !== null && <Code label="Answered">{output || "Nothing."}</Code>}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
});

/** What a tool was given, a part at a time, so that its text reads as it was written. */
function Given({ input }: { input: unknown }) {
  const parts =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? Object.entries(input).filter(([, value]) => value !== null)
      : null;
  if (!parts) return <Code label="Given">{shownAs(input)}</Code>;
  if (!parts.length) return <p className="text-muted-foreground">Given nothing.</p>;
  return parts.map(([name, value]) => (
    <Code key={name} label={`Given: ${name}`}>
      {shownAs(value)}
    </Code>
  ));
}
const shownAs = (value: unknown) =>
  typeof value === "object" && value !== null ? JSON.stringify(value, null, 2) : wordsIn(value);
