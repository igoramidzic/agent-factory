import { Link } from "react-router";
import type { Listed, Overview, ReviewRow, ReviewUsage } from "@af/admin-api";
import { AttentionIn } from "@/components/attention";
import { Bars, type Part } from "@/components/bars";
import { RequestLink, TEXT_LINK } from "@/components/code";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Page, Panel, Section } from "@/components/page";
import { FindingCounts, NotRunning } from "@/components/review-bits";
import { Stat, Stats } from "@/components/stat";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import { Ago, Running } from "@/components/time";
import { useApi, type Json } from "@/lib/api";
import { count, formatDuration, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { useOverview } from "@/lib/overview";
import { calendar, MONTH, timeOf } from "@/lib/periods";
import { REVIEW_WORDS } from "@/lib/review-words";
import { InUse } from "@/pages/review-evaluations/in-use";

type Reviews = NonNullable<Json<Overview>["reviews"]["data"]>;

/** Whether requests get their reviews, and what came of the latest ones. */
export function ReviewsOverviewPage() {
  const { query } = useOverview();
  return (
    <Page title="Overview" tab="Auto review">
      <OfArea area="reviews">
        <Loaded query={query}>
          {({ reviews: { data } }) =>
            data &&
            // It says so itself, with what to do first.
            (data.service.lookedAt ? (
              <>
                <AttentionIn area="reviews" />
                <Numbers reviews={data} />
                <LastWeeks />
                <Latest />
              </>
            ) : (
              <NotRunning service={data.service} />
            ))
          }
        </Loaded>
        <InUse />
      </OfArea>
    </Page>
  );
}

function Numbers({ reviews }: { reviews: Reviews }) {
  const { stages, readySince, day, medianSeconds, reviewSeconds, failed } = reviews;
  return (
    <Stats>
      <Stat
        label="Being reviewed"
        value={formatNumber(stages.reviewing)}
        hint={
          reviewSeconds !== null && (
            <span title="The median of last week">
              usually takes {formatDuration(reviewSeconds * 1000)}
            </span>
          )
        }
        to={to.queue}
      />
      <Stat
        label="In line"
        value={formatNumber(stages.ready + stages.lost)}
        hint={
          readySince && (
            <>
              longest wait <Running since={readySince} />
            </>
          )
        }
        to={to.queue}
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
        hint={medianSeconds === null ? "no review last week" : "median of last week"}
        to={to.reviewUsage}
      />
      <Stat
        label="Given up"
        value={formatNumber(failed)}
        hint={failed ? "until their next push" : undefined}
        to={failed ? to.reviews({ filter: "failed", open: "true" }) : undefined}
      />
    </Stats>
  );
}

const TIME = timeOf({ get: () => undefined }, MONTH);
const PARTS: Part<Json<ReviewUsage>["periods"][number]>[] = [
  {
    label: "Done",
    value: ({ found, clean, unchanged }) => found + clean + unchanged,
    className: "bg-chart-1",
  },
  { label: "Failed", value: ({ failed }) => failed, className: "bg-negative" },
];

/** Whether it is used more or less than it was. */
function LastWeeks() {
  const { data } = useApi<ReviewUsage>("/reviews/usage", TIME);
  if (!data?.periods.some((period) => PARTS.some(({ value }) => value(period)))) return null;
  return (
    <Bars
      title="Reviews in the last 4 weeks"
      description={
        <Link to={to.reviewUsage} className={TEXT_LINK}>
          {count(data.totals.requests, "request")} in{" "}
          {count(data.totals.repositories, "repository", "repositories")}
        </Link>
      }
      rows={data.periods}
      parts={PARTS}
      {...calendar(data.unit)}
    />
  );
}

const SHOWN = 5;

function Latest() {
  const { data } = useApi<Listed<ReviewRow>>("/reviews", { skip: 0 }, { every: 10_000 });
  if (!data?.rows.length) return null;
  return (
    <Section
      title="Latest reviews"
      actions={
        <Link to={to.reviews()} className={TEXT_LINK}>
          All reviews
        </Link>
      }
    >
      <Panel>
        <Table>
          <Head>
            <Row>
              <Column>Request</Column>
              <Column>State</Column>
              <Column className="max-md:hidden">Findings</Column>
              <Column className="max-sm:hidden">When</Column>
            </Row>
          </Head>
          <Body>
            {data.rows.slice(0, SHOWN).map((row) => (
              <Row key={row.id}>
                <Cell className="min-w-44">
                  <RequestLink request={row} />
                </Cell>
                <Cell>
                  <State word={REVIEW_WORDS[row.status]} />
                </Cell>
                <Cell className="max-md:hidden">
                  {row.status === "done" && <FindingCounts {...row} />}
                </Cell>
                <Cell className="text-muted-foreground max-sm:hidden">
                  <Ago at={row.at} />
                </Cell>
              </Row>
            ))}
          </Body>
        </Table>
      </Panel>
    </Section>
  );
}
