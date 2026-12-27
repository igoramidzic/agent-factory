import type { ReactNode } from "react";
import type { QueuedReview, ReviewQueue, Stage } from "../../../server/reviews";
import { RequestLink } from "@/components/code";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import { NotRunning, Reason } from "@/components/review-bits";
import { Stat, Stats } from "@/components/stat";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import { Ago, Running, Until } from "@/components/time";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { count, formatDuration, formatNumber } from "@/lib/format";
import { HOSTS, to } from "@/lib/links";
import { REVIEW_WORDS, TRIES } from "@/lib/words";

type Queued = Json<QueuedReview>;

/** The stages of a review from its push to its start, in the order in which they matter. */
const GROUPS: { title: string; text: string; stages: Stage[] }[] = [
  {
    title: "Being reviewed",
    text: "A process works on these right now. A review that takes longer than 20 minutes is stopped and tried again.",
    stages: ["reviewing"],
  },
  {
    title: "In line",
    text: "The oldest push is next, as soon as a place is free.",
    stages: ["lost", "ready"],
  },
  {
    title: "Just pushed",
    text: "Auto review waits half a minute after a push, in case another one follows.",
    stages: ["settling"],
  },
  {
    title: "Tries again",
    text: "The last try failed. The pauses get longer, and after five tries it waits for the next push.",
    stages: ["retry"],
  },
  {
    title: "On hold",
    text: "Auto review cannot get at their group or repository, or it no longer watches it.",
    stages: ["held", "unwatched"],
  },
];

export function QueuePage() {
  const query = useApi<ReviewQueue>("/reviews/queue", {}, { every: LIVE_MS });
  return (
    <Page title="Queue">
      <PageHeader
        title="Queue"
        description="Pull and merge requests that wait for a review or get one right now. Auto review looks at each open request of what it watches, again after each push."
      />
      <OfArea area="reviews">
        <Loaded query={query}>
          {(queue) => {
            const groups = GROUPS.map((group) => ({
              ...group,
              total: group.stages.reduce((sum, stage) => sum + queue.stages[stage], 0),
              rows: queue.rows.filter(({ stage }) => group.stages.includes(stage)),
            }));
            const empty = groups.every(({ total }) => !total);
            if (!queue.service.lookedAt) return <NotRunning service={queue.service} />;
            return (
              <>
                <NotRunning service={queue.service} />
                <Numbers queue={queue} />
                {empty && (
                  <Panel>
                    <Nothing>
                      Nothing waits. The last look for new requests was{" "}
                      <Ago at={queue.service.lookedAt} />.
                    </Nothing>
                  </Panel>
                )}
                {groups.map(({ total, ...group }) =>
                  total ? <Group key={group.title} {...group} total={total} /> : null,
                )}
              </>
            );
          }}
        </Loaded>
      </OfArea>
    </Page>
  );
}

function Numbers({ queue }: { queue: Json<ReviewQueue> }) {
  const { stages, readySince, day, medianSeconds, reviewSeconds, failed } = queue;
  const line = stages.ready + stages.lost;
  return (
    <Stats>
      <Stat
        label="Being reviewed"
        value={formatNumber(stages.reviewing)}
        hint={
          reviewSeconds !== null && (
            <span title="The median of last week">
              one usually takes {formatDuration(reviewSeconds * 1000)}
            </span>
          )
        }
      />
      <Stat
        label="In line"
        value={formatNumber(line)}
        hint={
          readySince ? (
            <>
              the longest wait is <Running since={readySince} />
            </>
          ) : (
            "Nobody waits for a place"
          )
        }
      />
      <Stat
        label="Reviewed in 24 hours"
        value={formatNumber(day.reviewed)}
        hint={count(day.findings, "finding")}
        to={to.reviews()}
      />
      <Stat
        label="From push to review"
        value={medianSeconds === null ? "–" : formatDuration(medianSeconds * 1000)}
        hint={medianSeconds === null ? "No review in the last week" : "the median of last week"}
      />
      <Stat
        label="Given up"
        value={formatNumber(failed)}
        hint={failed ? "until their next push" : "No open request"}
        to={failed ? to.reviews({ filter: "failed", open: "true" }) : undefined}
      />
    </Stats>
  );
}

function Group({
  title,
  text,
  rows,
  total,
  stages: [stage],
}: {
  title: string;
  text: string;
  rows: Queued[];
  total: number;
  stages: Stage[];
}) {
  const line = stage === "lost";
  const time = { reviewing: "For", lost: "Pushed", held: "For" }[stage as string] ?? "When";
  return (
    <Section
      title={
        <>
          {title}{" "}
          <span className="font-normal text-muted-foreground tabular-nums">
            {formatNumber(total)}
          </span>
        </>
      }
      description={text}
    >
      <Panel>
        <Table>
          <Head>
            <Row>
              {line && <Column className="w-10">Place</Column>}
              <Column>Request</Column>
              <Column className="md:w-40 xl:w-48">{time}</Column>
              <Column className="max-md:hidden md:w-60 xl:w-88">Why</Column>
            </Row>
          </Head>
          <Body>
            {rows.map((row, index) => (
              <Row key={row.id}>
                {line && <Cell className="tabular-nums">{index + 1}</Cell>}
                <Cell>
                  <RequestLink request={row} />
                  <p className="pl-6 text-muted-foreground">
                    {row.author && `by ${row.author}`}
                    <span className="md:hidden">
                      {row.author && " · "}
                      <Why row={row} />
                    </span>
                  </p>
                </Cell>
                <Cell className="whitespace-nowrap">
                  <When row={row} />
                </Cell>
                <Cell className="max-md:hidden">
                  <Why row={row} />
                  <p className="text-muted-foreground">{triesOf(row)}</p>
                </Cell>
              </Row>
            ))}
          </Body>
        </Table>
        {total > rows.length && (
          <p className="border-t px-4 py-2.5 text-muted-foreground">
            and {count(total - rows.length, "other")} after these
          </p>
        )}
      </Panel>
    </Section>
  );
}

/** The try that goes on counts as well. The first one says nothing. */
function triesOf({ stage, attempts }: Queued) {
  if (stage === "reviewing") return attempts > 1 && `Try ${attempts} of ${TRIES}`;
  return attempts > 0 && `after ${attempts} of ${TRIES} tries`;
}

function When({ row }: { row: Queued }): ReactNode {
  switch (row.stage) {
    case "reviewing":
      return (
        <State word={REVIEW_WORDS.running}>
          {row.startedAt && <Running since={row.startedAt} />}
        </State>
      );
    case "ready":
    case "lost":
      return <Ago at={row.queuedAt} />;
    case "settling":
      return (
        <>
          starts <Until at={row.dueAt} />
        </>
      );
    case "retry":
      return (
        <>
          tries again <Until at={row.dueAt} />
        </>
      );
    default:
      return <Running since={row.queuedAt} />;
  }
}

function Why({ row }: { row: Queued }): ReactNode {
  if (row.stage === "unwatched") return `${row.scope} is no longer in the settings`;
  if (row.scopeProblem)
    return row.scopeProblem === "no_access"
      ? `${HOSTS[row.provider]} refuses the account in ${row.scope}`
      : `${HOSTS[row.provider]} does not answer for ${row.scope}`;
  if (row.stage === "lost") return "Its process went away. Another one starts over";
  if (row.reason) return <Reason reason={row.reason} />;
  return row.again ? "A new push" : "First review";
}
