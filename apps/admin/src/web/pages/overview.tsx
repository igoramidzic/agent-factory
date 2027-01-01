import { ChevronRightIcon, CircleCheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { Area, ChatSummary, IndexState, Look, Overview } from "@af/admin-api";
import { Attention } from "@/components/attention";
import { CommandLine } from "@/components/command-line";
import { LatestPanel, useChatStatus, useReviewStatus } from "@/components/evaluations/latest";
import { ICONS } from "@/components/layout/navigation";
import { Loaded } from "@/components/loaded";
import { Page, Panel, Section } from "@/components/page";
import { State } from "@/components/state";
import { Ago, Running } from "@/components/time";
import type { Json } from "@/lib/api";
import { useApp } from "@/lib/app-info";
import { noticeOf } from "@/lib/areas";
import type { Item } from "@/lib/attention";
import { CHAT_WORDS } from "@/lib/chat-words";
import { count, formatMinutes, formatNumber } from "@/lib/format";
import { RUN_WORDS } from "@/lib/index-words";
import { useOverview } from "@/lib/overview";
import { homeOf, PARTS } from "@/lib/places";
import { REVIEW_WORDS } from "@/lib/review-words";

type Reviews = NonNullable<Json<Overview>["reviews"]["data"]>;

/** Where one arrives: the three parts side by side, and what is wrong with any of them. */
export function OverviewPage() {
  const { query, items } = useOverview();
  return (
    <Page title="Overview">
      <Loaded query={query}>
        {({ index, reviews, chats }) => (
          <>
            <Health
              items={items}
              missing={
                [index, reviews, chats].filter(({ problem }) => problem === "missing").length
              }
            />
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-3">
              <AreaCard area="index" look={index}>
                {(data) => <IndexNumbers index={data} />}
              </AreaCard>
              <AreaCard area="reviews" look={reviews}>
                {(data) => <ReviewNumbers reviews={data} />}
              </AreaCard>
              <AreaCard area="chats" look={chats}>
                {(data) => <ChatNumbers chats={data} />}
              </AreaCard>
            </div>
            <Evaluated />
          </>
        )}
      </Loaded>
    </Page>
  );
}

/** Whether anybody has looked at how good the latest changes are. */
function Evaluated() {
  const all = [useReviewStatus(), useChatStatus({ enabled: useApp().evaluator })];
  return (
    all.some(Boolean) && (
      <Section title="Were the latest changes evaluated?">
        <LatestPanel all={all} />
      </Section>
    )
  );
}

function Health({ items: all, missing }: { items: Item[]; missing: number }) {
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
  if (items.length) return <Attention items={items} />;
  return (
    <Panel className="flex items-center gap-3 p-4">
      <CircleCheckIcon aria-hidden="true" className="size-5 shrink-0 text-positive" />
      <h2 className="text-sm font-medium">
        {missing ? "All that is set up works" : "Everything is all right"}
      </h2>
    </Panel>
  );
}

function AreaCard<T>({
  area,
  look,
  children,
}: {
  area: Exclude<Area, "evaluator">;
  look: Look<T>;
  children: (data: T) => ReactNode;
}) {
  const part = PARTS.find(({ id }) => id === area)!;
  const Icon = ICONS[area];
  const missing = noticeOf(area, "missing", { deployed: useApp().deployed });
  return (
    <Panel className="grid grid-cols-[minmax(0,1fr)] content-start">
      <h2 className="border-b text-sm font-medium">
        <Link
          to={homeOf(part)}
          className="flex items-center gap-2 px-4 py-3 outline-none hover:bg-foreground/[0.03] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          <span className="flex-1">{part.label}</span>
          <ChevronRightIcon aria-hidden="true" className="size-4 text-muted-foreground" />
        </Link>
      </h2>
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
  const { running, last, asOf, read, repositories } = index;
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
      </dl>
    </>
  );
}

function ReviewNumbers({ reviews }: { reviews: Reviews }) {
  const { service, day, medianSeconds } = reviews;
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
        <Line label="Reviewed in 24 hours">{formatNumber(day.reviewed)}</Line>
        <Line label="From push to review">
          {medianSeconds === null ? "–" : formatMinutes(medianSeconds * 1000)}
        </Line>
      </dl>
    </>
  );
}

function ChatNumbers({ chats }: { chats: Json<ChatSummary> }) {
  const { working, day } = chats;
  return (
    <>
      {working ? (
        <State word={CHAT_WORDS.working}>{count(working, "chat")} at work</State>
      ) : (
        <p>No chat is at work right now.</p>
      )}
      <dl className="grid gap-1.5">
        <Line label="Answers in 24 hours">{formatNumber(day.ended - day.failed)}</Line>
        <Line label="Failed in 24 hours">{formatNumber(day.failed)}</Line>
      </dl>
    </>
  );
}
