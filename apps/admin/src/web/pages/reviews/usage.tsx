import type { ReviewCounts, ReviewTotals, ReviewUsage } from "@af/admin-api";
import { Bars, Durations, type Part } from "@/components/bars";
import { Breakdown } from "@/components/breakdown";
import { Change } from "@/components/change";
import { Model } from "@/components/chat-bits";
import { HostIcon, Slug } from "@/components/code";
import { Choice, FilterRow } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader, Panel } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import type { Series } from "@/components/timeline";
import { useApi, type Json } from "@/lib/api";
import { count, formatMinutes, formatNumber, formatShare, formatShort } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { to } from "@/lib/links";
import { calendar, MONTH, timeOf, TIMES } from "@/lib/periods";
import { coveredWords } from "@/lib/words";

type Data = Json<ReviewUsage>;
type Period = Data["periods"][number];

/** How much auto review does, for whom and how fast. */
export function ReviewUsagePage() {
  const filters = useFilters();
  const query = useApi<ReviewUsage>("/reviews/usage", timeOf(filters, MONTH));
  return (
    <Page title="Usage of auto review">
      <PageHeader
        title="Usage"
        description="How many reviews auto review did, how much they found and how many requests it reached. Each push gets a review of its own."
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
          {(usage) =>
            reviewsOf(usage.totals) + usage.totals.failed + usage.covered.length ? (
              <Report usage={usage} />
            ) : (
              <Panel>
                <Nothing>Auto review had nothing to do in this time.</Nothing>
              </Panel>
            )
          }
        </Loaded>
      </OfArea>
    </Page>
  );
}

const reviewsOf = ({ found, clean, unchanged }: ReviewCounts) => found + clean + unchanged;
const findingsOf = ({ findings: { high, medium, low } }: ReviewCounts) => high + medium + low;
const tokensOf = ({ tokens }: ReviewCounts) => tokens && tokens.input + tokens.output;
const minutes = (milliseconds: number | null) =>
  milliseconds === null ? "–" : formatMinutes(milliseconds);

const REVIEWS: Part<Period>[] = [
  { label: "With findings", value: ({ found }) => found, className: "bg-chart-1" },
  { label: "Nothing found", value: ({ clean }) => clean, className: "bg-chart-2" },
  { label: "Nothing new to read", value: ({ unchanged }) => unchanged, className: "bg-chart-3" },
  { label: "Failed", value: ({ failed }) => failed, className: "bg-negative" },
];
const FINDINGS: Part<Period>[] = [
  { label: "High", value: ({ findings }) => findings.high, className: "bg-chart-1" },
  { label: "Medium", value: ({ findings }) => findings.medium, className: "bg-chart-2" },
  { label: "Low", value: ({ findings }) => findings.low, className: "bg-chart-3" },
];
const TOKENS: Part<Period>[] = [
  { label: "Written", value: ({ tokens }) => tokens?.output ?? 0, className: "bg-chart-1" },
  {
    label: "Read",
    value: ({ tokens }) => (tokens ? tokens.input - tokens.cached : 0),
    className: "bg-chart-2",
  },
  {
    label: "Read from the cache",
    value: ({ tokens }) => tokens?.cached ?? 0,
    className: "bg-chart-3",
  },
];
const TIME: Series<Period>[] = [
  { label: "Half within", value: ({ time }) => time.half, className: "bg-chart-1" },
  { label: "19 of 20 within", value: ({ time }) => time.most, className: "bg-chart-3" },
];

function Report({ usage }: { usage: Data }) {
  const { unit, periods, totals, before, covered, repositories, models } = usage;
  const during = calendar(unit);
  const ended = covered.reduce((sum, { requests }) => sum + requests, 0);
  const busiest = Math.max(1, ...repositories.rows.map(({ reviews }) => reviews));
  const most = Math.max(1, ...models.map(({ reviews }) => reviews));
  return (
    <>
      <Numbers totals={totals} before={before} />
      <Bars title="Reviews" rows={periods} parts={REVIEWS} {...during} />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
        <Bars
          title="Findings"
          description="What it wrote on requests, by how grave it is."
          rows={periods}
          parts={FINDINGS}
          {...during}
        />
        <Durations
          title="From the push to the review"
          description="With the time in line and any tries that failed."
          rows={periods}
          parts={TIME}
          {...during}
        />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
          <Breakdown
            title="Requests that got a review"
            description="Of those that were merged or closed in this time."
            none="No request was merged or closed in this time."
            rows={covered.map(({ what, requests }) => {
              const { label, text } = coveredWords(what);
              return {
                key: what,
                label,
                hint: text,
                share: requests / ended,
                value: (
                  <>
                    {formatShare(requests, ended)}
                    <span className="block text-muted-foreground">{formatNumber(requests)}</span>
                  </>
                ),
                className:
                  what === "reviewed"
                    ? "bg-chart-1"
                    : what === "failed"
                      ? "bg-negative"
                      : "bg-chart-3",
              };
            })}
          />
          <Breakdown
            title="By model"
            none="No model was asked in this time."
            rows={models.map(({ model, reviews, findings, time, tokens }) => ({
              key: model ?? "",
              label: model ? (
                <Model model={model} />
              ) : (
                <span className="text-muted-foreground">Not known</span>
              ),
              hint: [
                `${Number((findings / (reviews || 1)).toFixed(1))} findings for each review`,
                time.half !== null && `half within ${minutes(time.half)}`,
                tokens && `${formatShort(tokens.input + tokens.output)} tokens`,
              ]
                .filter(Boolean)
                .join(", "),
              share: reviews / most,
              value: count(reviews, "review"),
            }))}
          />
        </div>
        <Breakdown
          title="By repository"
          none="No review was done in this time."
          rows={repositories.rows.map(({ provider, project, requests, reviews, findings }) => ({
            key: `${provider} ${project}`,
            label: (
              <span className="flex min-w-0 items-start gap-2">
                <HostIcon provider={provider} className="mt-0.5" />
                <Slug>{project}</Slug>
              </span>
            ),
            hint: `${count(requests, "request")}, ${count(findings, "finding")}`,
            share: reviews / busiest,
            value: count(reviews, "review"),
          }))}
          below={
            repositories.total > repositories.rows.length &&
            `The busiest ${formatNumber(repositories.rows.length)} of ${formatNumber(repositories.total)}.`
          }
        />
      </div>
      {totals.tokens && (
        <Bars
          title="Tokens"
          description="Those of tries that failed count as well. Before auto review kept them, there are none here."
          rows={periods}
          parts={TOKENS}
          {...during}
          format={formatShort}
        />
      )}
    </>
  );
}

function Numbers({ totals, before }: { totals: ReviewTotals; before: ReviewTotals }) {
  const [reviews, findings, tokens] = [reviewsOf(totals), findingsOf(totals), tokensOf(totals)];
  const read = totals.found + totals.clean;
  return (
    <Stats>
      <Stat
        label="Reviews"
        value={formatShort(reviews)}
        to={to.reviews()}
        hint={
          <>
            on {count(totals.requests, "request")}
            <Change now={reviews} before={reviewsOf(before)} />
          </>
        }
      />
      <Stat
        label="Findings"
        value={formatShort(findings)}
        to={to.findings()}
        hint={
          <>
            {formatShare(totals.found, read)} of the reviews had one
            <Change now={findings} before={findingsOf(before)} />
          </>
        }
      />
      <Stat
        label="People"
        value={formatNumber(totals.people)}
        hint={
          <>
            opened requests in {count(totals.repositories, "repository", "repositories")}
            <Change now={totals.people} before={before.people} />
          </>
        }
      />
      <Stat
        label="From push to review"
        value={minutes(totals.time.half)}
        hint={
          <>
            {totals.time.most !== null && `19 of 20 within ${minutes(totals.time.most)}`}
            {before.time.half !== null && (
              <span className="block">{minutes(before.time.half)} before</span>
            )}
          </>
        }
      />
      <Stat
        label="Tokens"
        value={tokens === null ? "–" : formatShort(tokens)}
        hint={
          tokens === null ? (
            "Not kept for these reviews"
          ) : (
            <>
              {formatShort(Math.round(tokens / (read || 1)))} for each review
              <Change now={tokens} before={tokensOf(before)} />
            </>
          )
        }
      />
    </Stats>
  );
}
