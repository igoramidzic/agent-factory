import {
  ArrowRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  OctagonXIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type {
  Area,
  ChatSummary,
  IndexState,
  Look,
  Overview,
  ReviewUsage,
  Usage,
} from "@af/admin-api";
import { Bars, type Part } from "@/components/bars";
import { TEXT_LINK } from "@/components/code";
import { CommandLine } from "@/components/command-line";
import { Loaded } from "@/components/loaded";
import { Page, PageHeader, Panel, Section } from "@/components/page";
import { State } from "@/components/state";
import { Ago, Running } from "@/components/time";
import { useApi, type Json } from "@/lib/api";
import { useApp } from "@/lib/app-info";
import { noticeOf } from "@/lib/areas";
import type { Item } from "@/lib/attention";
import { count, formatMinutes, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { useOverview } from "@/lib/overview";
import { calendar, MONTH, timeOf } from "@/lib/periods";
import { cn } from "@/lib/utils";
import { CHAT_WORDS, REVIEW_WORDS, RUN_WORDS } from "@/lib/words";

type Reviews = NonNullable<Json<Overview>["reviews"]["data"]>;

export function OverviewPage() {
  const { query, items } = useOverview();
  return (
    <Page title="Overview">
      <PageHeader
        title="Overview"
        description="How Agent Factory is doing: the chats, the index of the code that they look things up in, and the automatic reviews."
      />
      <Loaded query={query}>
        {({ index, reviews, chats }) => (
          <>
            <Attention
              items={items}
              missing={
                [index, reviews, chats].filter(({ problem }) => problem === "missing").length
              }
            />
            {/* The cards share their rows, so that their parts stand side by side. */}
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-3 lg:grid-rows-[auto_1fr_auto] lg:gap-y-0">
              <AreaCard
                area="index"
                title="Codebase index"
                text="Reads all repositories, so that chats know what is in them."
                look={index}
                links={[
                  { label: "Repositories", to: to.repositories() },
                  { label: "Runs", to: to.runs },
                ]}
              >
                {(data) => <IndexNumbers index={data} />}
              </AreaCard>
              <AreaCard
                area="reviews"
                title="Auto review"
                text="Reviews pull and merge requests when somebody pushes."
                look={reviews}
                links={[
                  { label: "Queue", to: to.queue },
                  { label: "Reviews", to: to.reviews() },
                ]}
              >
                {(data) => <ReviewNumbers reviews={data} />}
              </AreaCard>
              <AreaCard
                area="chats"
                title="Chats"
                text="People ask about code and let the agent change it."
                look={chats}
                links={[
                  { label: "Activity", to: to.chats },
                  { label: "Usage", to: to.usage },
                ]}
              >
                {(data) => <ChatNumbers chats={data} />}
              </AreaCard>
            </div>
            <LastWeeks reviews={reviews.problem === null} chats={chats.problem === null} />
          </>
        )}
      </Loaded>
    </Page>
  );
}

const FOUR_WEEKS = timeOf({ get: () => undefined }, MONTH);
const ANSWERS: Part<Json<Usage>["periods"][number]>[] = [
  {
    label: "Answered",
    value: ({ turns, failed, stopped }) => turns - failed - stopped,
    className: "bg-chart-1",
  },
  { label: "Stopped", value: ({ stopped }) => stopped, className: "bg-chart-3" },
  { label: "Failed", value: ({ failed }) => failed, className: "bg-negative" },
];
const REVIEWS: Part<Json<ReviewUsage>["periods"][number]>[] = [
  {
    label: "Done",
    value: ({ found, clean, unchanged }) => found + clean + unchanged,
    className: "bg-chart-1",
  },
  { label: "Failed", value: ({ failed }) => failed, className: "bg-negative" },
];

/** Whether both are used more or less than they were. One that has nothing to show stays away. */
function LastWeeks(parts: { reviews: boolean; chats: boolean }) {
  const chats = useApi<Usage>("/chats/usage", FOUR_WEEKS, { enabled: parts.chats }).data;
  const reviews = useApi<ReviewUsage>("/reviews/usage", FOUR_WEEKS, {
    enabled: parts.reviews,
  }).data;
  const done = reviews && anyOf(reviews.periods, REVIEWS);
  const asked = chats && anyOf(chats.periods, ANSWERS);
  if (!done && !asked) return null;
  return (
    <Section title="The last 4 weeks">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
        {done && (
          <Bars
            title="Reviews of requests"
            description={
              <>
                {count(reviews.totals.requests, "request")} in{" "}
                {count(reviews.totals.repositories, "repository", "repositories")}.{" "}
                <Link to={to.reviewUsage} className={TEXT_LINK}>
                  More about them
                </Link>
              </>
            }
            rows={reviews.periods}
            parts={REVIEWS}
            {...calendar(reviews.unit)}
          />
        )}
        {asked && (
          <Bars
            title="Answers of the chats"
            description={
              <>
                {count(chats.totals.people, "person", "people")} in{" "}
                {count(chats.totals.chats, "chat")}.{" "}
                <Link to={to.usage} className={TEXT_LINK}>
                  More about them
                </Link>
              </>
            }
            rows={chats.periods}
            parts={ANSWERS}
            {...calendar(chats.unit)}
          />
        )}
      </div>
    </Section>
  );
}

const anyOf = <T,>(rows: T[], parts: Part<T>[]) =>
  rows.some((row) => parts.some(({ value }) => value(row)));

const TONES: Record<Item["tone"], { icon: LucideIcon; className: string; label: string }> = {
  bad: { icon: OctagonXIcon, className: "text-negative", label: "Does not work" },
  warn: { icon: CircleAlertIcon, className: "text-warning", label: "Worth a look" },
};

function Attention({ items: all, missing }: { items: Item[]; missing: number }) {
  const { database, deployed } = useApp();
  // What keeps the whole database from answering is one thing, and not one for each part.
  const items = all.filter(
    ({ title }, index) => all.findIndex((other) => other.title === title) === index,
  );
  if (missing === 3)
    return (
      <Panel className="grid gap-1 p-4">
        <h2 className="text-sm font-medium">Nothing has run with this database yet</h2>
        <p className="max-w-3xl leading-relaxed text-muted-foreground">
          The three parts below say how each one begins.
          {!deployed &&
            ` If you did not mean ${database.name} on ${database.host}, set DATABASE_URL in .env and start the admin app again.`}
        </p>
      </Panel>
    );
  if (!items.length)
    return (
      <Panel className="flex items-center gap-3 p-4">
        <CircleCheckIcon aria-hidden="true" className="size-5 shrink-0 text-positive" />
        <h2 className="text-sm font-medium">
          {missing ? "All that is set up works" : "Everything is all right"}
        </h2>
      </Panel>
    );
  return (
    <section aria-labelledby="attention" className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <h2 id="attention" className="text-sm font-medium">
        {items.length === 1 ? "One thing needs a look" : `${items.length} things need a look`}
      </h2>
      <Panel>
        <ul className="divide-y">
          {items.map(({ tone, title, text, to }) => {
            const { icon: Icon, className, label } = TONES[tone];
            return (
              <li
                key={title}
                className="relative flex items-start gap-3 px-4 py-3 hover:bg-foreground/[0.03]"
              >
                <span title={label}>
                  <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", className)} />
                  <span className="sr-only">{label}: </span>
                </span>
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <Link
                    to={to}
                    className="font-medium outline-none [overflow-wrap:anywhere] after:absolute after:inset-0 focus-visible:after:ring-1 focus-visible:after:ring-ring"
                  >
                    {title}
                  </Link>
                  <p className="max-w-3xl [overflow-wrap:anywhere] text-muted-foreground">{text}</p>
                </div>
                <ArrowRightIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
              </li>
            );
          })}
        </ul>
      </Panel>
    </section>
  );
}

function AreaCard<T>({
  area,
  title,
  text,
  look,
  links,
  children,
}: {
  area: Area;
  title: string;
  text: string;
  look: Look<T>;
  links: { label: string; to: string }[];
  children: (data: T) => ReactNode;
}) {
  const missing = noticeOf(area, "missing", { deployed: useApp().deployed });
  return (
    <Panel className="grid grid-cols-[minmax(0,1fr)] lg:row-span-3 lg:grid-rows-subgrid">
      <div className="grid content-start gap-0.5 border-b px-4 py-3">
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="text-muted-foreground">{text}</p>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-3 p-4">
        {look.problem === null ? (
          children(look.data)
        ) : look.problem === "missing" ? (
          <>
            <p className="font-medium">{missing.title}</p>
            <p className="text-muted-foreground">{missing.text}</p>
            {missing.command && (
              <CommandLine label="Copy the command">{missing.command}</CommandLine>
            )}
          </>
        ) : (
          <State word={{ ...REVIEW_WORDS.failed, label: "Cannot be read" }} />
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t px-4 py-2.5">
        {links.map(({ label, to }) => (
          <Link
            key={to}
            to={to}
            className="font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
          >
            {label}
          </Link>
        ))}
      </div>
    </Panel>
  );
}

const Line = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="text-right font-medium tabular-nums">{children}</dd>
  </div>
);

function IndexNumbers({ index }: { index: Json<IndexState> }) {
  const { running, last, asOf, read, repositories, waiting, failing } = index;
  return (
    <>
      {running ? (
        <State word={RUN_WORDS.running}>
          Running for <Running since={running.startedAt} />
        </State>
      ) : last ? (
        <State word={RUN_WORDS[last.outcome]}>
          Last run: {RUN_WORDS[last.outcome].label.toLowerCase()}
        </State>
      ) : (
        <p>There has been no run yet.</p>
      )}
      <dl className="grid gap-1.5">
        <Line label="Up to date as of">
          <Ago at={asOf} />
        </Line>
        <Line label="Repositories">
          {read === repositories
            ? formatNumber(read)
            : `${formatNumber(read)} of ${formatNumber(repositories)}`}
        </Line>
        <Line label="Waiting to be read">{formatNumber(waiting)}</Line>
        <Line label="Could not be read">{formatNumber(failing)}</Line>
      </dl>
    </>
  );
}

function ReviewNumbers({ reviews }: { reviews: Reviews }) {
  const { service, stages, day, medianSeconds } = reviews;
  return (
    <>
      {service.lookedAt ? (
        <State word={service.running ? REVIEW_WORDS.running : REVIEW_WORDS.failed}>
          {service.running ? "Running" : "Not running"}
        </State>
      ) : (
        <p>It watches nothing yet.</p>
      )}
      <dl className="grid gap-1.5">
        <Line label="Being reviewed">{formatNumber(stages.reviewing)}</Line>
        <Line label="In line">{formatNumber(stages.ready + stages.lost)}</Line>
        <Line label="Reviewed in 24 hours">{formatNumber(day.reviewed)}</Line>
        <Line label="From push to review">
          {medianSeconds === null ? "–" : formatMinutes(medianSeconds * 1000)}
        </Line>
      </dl>
    </>
  );
}

function ChatNumbers({ chats }: { chats: Json<ChatSummary> }) {
  const { working, waiting, day } = chats;
  return (
    <>
      {working ? (
        <State word={CHAT_WORDS.working}>{count(working, "chat")} at work</State>
      ) : (
        <p>No chat is at work right now.</p>
      )}
      <dl className="grid gap-1.5">
        <Line label="Wait for a place">{formatNumber(waiting)}</Line>
        <Line label="People in 24 hours">{formatNumber(day.people)}</Line>
        <Line label="Answers in 24 hours">{formatNumber(day.ended - day.failed)}</Line>
        <Line label="Failed in 24 hours">{formatNumber(day.failed)}</Line>
      </dl>
    </>
  );
}
