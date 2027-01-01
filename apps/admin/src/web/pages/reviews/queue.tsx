import type { ReactNode } from "react";
import type { QueuedReview, ReviewQueue, Stage } from "@af/admin-api";
import { RequestLink } from "@/components/code";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, Panel, Section } from "@/components/page";
import { NotRunning, Reason } from "@/components/review-bits";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import { Ago, Running, Until } from "@/components/time";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { count, formatNumber } from "@/lib/format";
import { HOSTS } from "@/lib/links";
import { REVIEW_WORDS, TRIES } from "@/lib/review-words";

type Queued = Json<QueuedReview>;

/** The stages of a review from its push to its start, in the order in which they matter. */
const GROUPS: { title: string; text?: string; stages: Stage[] }[] = [
  {
    title: "Being reviewed",
    text: undefined,
    stages: ["reviewing"],
  },
  {
    title: "In line",
    text: "The oldest push is next.",
    stages: ["lost", "ready"],
  },
  {
    title: "Just pushed",
    text: "A review starts half a minute after the last push.",
    stages: ["settling"],
  },
  {
    title: "Tries again",
    text: "The last try failed. After five it waits for the next push.",
    stages: ["retry"],
  },
  {
    title: "On hold",
    text: "Auto review cannot get at them, or no longer watches them.",
    stages: ["held", "unwatched"],
  },
];

export function QueuePage() {
  const query = useApi<ReviewQueue>("/reviews/queue", {}, { every: LIVE_MS });
  return (
    <Page title="Queue">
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

function Group({
  title,
  text,
  rows,
  total,
  stages: [stage],
}: {
  title: string;
  text?: string;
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
  if (row.stage === "unwatched") return `${row.scope} is no longer chosen`;
  if (row.scopeProblem)
    return row.scopeProblem === "no_access"
      ? `${HOSTS[row.provider]} refuses the account in ${row.scope}`
      : `${HOSTS[row.provider]} does not answer for ${row.scope}`;
  if (row.stage === "lost") return "Its process went away. Another one starts over";
  if (row.reason) return <Reason reason={row.reason} />;
  return row.again ? "A new push" : "First review";
}
