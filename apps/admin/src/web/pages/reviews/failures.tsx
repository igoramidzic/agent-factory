import type { ReviewFailures, ReviewOutcomes } from "@af/admin-api";
import { Bars, type Part } from "@/components/bars";
import { Breakdown, Causes } from "@/components/breakdown";
import { Change, ShareChange } from "@/components/change";
import { HostIcon, RequestLink, Slug } from "@/components/code";
import { Choice, FilterRow } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { useApi, type Json } from "@/lib/api";
import { count, formatNumber, formatShare, formatShort } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { calendar, MONTH, timeOf, TIMES } from "@/lib/periods";
import { REASONS, REVIEW_WORDS, TRIES } from "@/lib/words";

type Data = Json<ReviewFailures>;
type Period = Data["periods"][number];

/** What goes wrong with auto review, since when and where. */
export function ReviewFailuresPage() {
  const filters = useFilters();
  const query = useApi<ReviewFailures>("/reviews/failures", timeOf(filters, MONTH), {
    every: 60_000,
  });
  return (
    <Page title="Failures of auto review">
      <PageHeader
        title="Failures"
        description={`Which reviews failed, why and where. A review has ${TRIES} tries before auto review gives up on it and waits for the next push. The small bars show when each cause came up.`}
      />
      <OfArea area="reviews">
        <FilterRow>
          <Choice
            filters={filters}
            name="time"
            label="How far back"
            options={TIMES}
            standard={MONTH}
          />
        </FilterRow>
        <Loaded query={query}>
          {(data) =>
            endedOf(data.totals) + data.reasons.length + data.totals.superseded ? (
              <Report data={data} />
            ) : (
              <Panel>
                <Nothing>No review ended in this time.</Nothing>
              </Panel>
            )
          }
        </Loaded>
      </OfArea>
    </Page>
  );
}

const endedOf = ({ done, recovered, failed }: ReviewOutcomes) => done + recovered + failed;

/** Those that went well are only counted: there are so many that they would hide the others. */
const PARTS: Part<Period>[] = [
  { label: "Gave up", value: ({ failed }) => failed, className: "bg-negative" },
  { label: "Done on another try", value: ({ recovered }) => recovered, className: "bg-chart-2" },
  { label: "Cut short by a push", value: ({ superseded }) => superseded, className: "bg-chart-3" },
];

function Report({ data }: { data: Data }) {
  const { unit, periods, totals, before, reasons, repositories, tokens, latest } = data;
  const gaveUp = { count: totals.failed, of: endedOf(totals) };
  const worst = Math.max(1, ...repositories.rows.map(({ failed }) => failed));
  return (
    <>
      <Stats>
        <Stat
          label="Gave up"
          value={formatShare(gaveUp.count, gaveUp.of)}
          hint={
            <>
              {formatNumber(gaveUp.count)} of {count(gaveUp.of, "review")}
              <ShareChange
                now={gaveUp}
                before={{ count: before.failed, of: endedOf(before) }}
                better="down"
              />
            </>
          }
        />
        <Stat
          label="Done on another try"
          value={formatNumber(totals.recovered)}
          hint={<Change now={totals.recovered} before={before.recovered} />}
        />
        <Stat
          label="Cut short by a push"
          value={formatNumber(totals.superseded)}
          hint="The newer push gets a review of its own"
        />
        <Stat
          label="Tokens for nothing"
          value={tokens ? formatShare(tokens.lost, tokens.all) : "–"}
          hint={
            tokens
              ? `${formatShort(tokens.lost)} went to tries without a result`
              : "Not kept for these reviews"
          }
        />
      </Stats>
      <Bars
        title="Reviews that did not go smoothly"
        rows={periods}
        parts={PARTS}
        {...calendar(unit)}
        more={[{ label: "Done at once", value: ({ done }) => formatNumber(done) }]}
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
        <Causes
          title="Why tries failed"
          none="No try failed in this time."
          rows={reasons.map((cause) => ({
            ...REASONS[cause.reason],
            count: cause.count,
            periods: cause.periods,
            more: (
              <>
                {cause.gaveUp
                  ? `Gave up ${count(cause.gaveUp, "time")}`
                  : "Another try helped or is still to come"}
                , in {count(cause.repositories, "repository", "repositories")}, last{" "}
                <Ago at={cause.lastAt} />
              </>
            ),
          }))}
        />
        <Breakdown
          title="Where it gave up"
          none="It did not give up on any review in this time."
          rows={repositories.rows.map(({ provider, project, failed, reviews }) => ({
            key: `${provider} ${project}`,
            label: (
              <span className="flex min-w-0 items-start gap-2">
                <HostIcon provider={provider} className="mt-0.5" />
                <Slug>{project}</Slug>
              </span>
            ),
            hint: `${formatShare(failed, failed + reviews)} of ${count(failed + reviews, "review")}`,
            share: failed / worst,
            value: formatNumber(failed),
            className: "bg-negative",
          }))}
          below={
            repositories.total > repositories.rows.length &&
            `The first ${formatNumber(repositories.rows.length)} of ${formatNumber(repositories.total)}.`
          }
        />
      </div>
      {latest.length > 0 && (
        <Section title="The last ones it gave up on">
          <Panel>
            <Table>
              <Head>
                <Row>
                  <Column>Request</Column>
                  <Column>Why</Column>
                  <Column className="max-md:hidden">Since then</Column>
                  <Column className={NUMBER}>When</Column>
                </Row>
              </Head>
              <Body>
                {latest.map((failed) => (
                  <Row key={failed.id + failed.at}>
                    <Cell>
                      <RequestLink request={failed} />
                    </Cell>
                    <Cell>{REASONS[failed.reason ?? "unknown"].label}</Cell>
                    <Cell className="max-md:hidden">
                      {failed.since ? (
                        <State word={REVIEW_WORDS.done}>Reviewed after another push</State>
                      ) : (
                        <span className="text-muted-foreground">No review yet</span>
                      )}
                    </Cell>
                    <Cell className={`${NUMBER} whitespace-nowrap text-muted-foreground`}>
                      <Ago at={failed.at} />
                    </Cell>
                  </Row>
                ))}
              </Body>
            </Table>
          </Panel>
        </Section>
      )}
    </>
  );
}
