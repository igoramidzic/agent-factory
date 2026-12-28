import type {
  Feedback,
  FeedbackPeriod,
  FeedbackSegment,
  FeedbackUnit,
  SegmentBy,
  Severity,
  Tally,
} from "@af/admin-api";
import { Link } from "react-router";
import { Bars, ShareBar, type Part as BarPart } from "@/components/bars";
import { ChartPanel } from "@/components/chart-panel";
import { Model } from "@/components/chat-bits";
import { LINK, RequestLink, Slug, TEXT_LINK } from "@/components/code";
import { Explained } from "@/components/experiment-bits";
import { Choice, FilterRow, Pick, SearchBox } from "@/components/filters";
import { FindingCard } from "@/components/finding";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import { Plot } from "@/components/plot";
import { Emoji, SeverityMark } from "@/components/review-bits";
import { Stat, Stats } from "@/components/stat";
import { TONES } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { useApi, type Json } from "@/lib/api";
import {
  addUp,
  changeOf,
  inSteps,
  likely,
  MEASURES,
  type Measure,
  type Part,
  type Step,
} from "@/lib/feedback";
import { useFilters, type Filters } from "@/lib/filters";
import { count, formatDate, formatDay, formatNumber, formatShare } from "@/lib/format";
import { to } from "@/lib/links";
import { overTime, PERCENT } from "@/lib/scale";
import { cn } from "@/lib/utils";
import { OBJECTIONS, SEVERITY_WORDS } from "@/lib/words";
import { ZONE } from "@/lib/zone";

/** Up to four weeks go by day. Beyond that a day is too thin a bar, and has too few findings. */
const TIMES: { value: string; label: string; last: number; unit: FeedbackUnit }[] = [
  { value: "7d", label: "7 days", last: 7, unit: "day" },
  { value: "14d", label: "14 days", last: 14, unit: "day" },
  { value: "4w", label: "4 weeks", last: 28, unit: "day" },
  { value: "12w", label: "12 weeks", last: 12, unit: "week" },
  { value: "26w", label: "26 weeks", last: 26, unit: "week" },
];
const QUARTER = TIMES[3]!;
/** What a segment is, and the filter that a click on one sets. */
const SEGMENTS: { value: SegmentBy; label: string; filter: string }[] = [
  { value: "model", label: "Model", filter: "model" },
  { value: "severity", label: "Severity", filter: "severity" },
  { value: "project", label: "Repository", filter: "q" },
  { value: "reviewer", label: "Instructions", filter: "reviewer" },
];
/** A share of fewer findings than this is hardly more than chance. */
const FEW = 10;

type Data = Json<Feedback>;
type Period = Json<FeedbackPeriod>;
type Segment = Json<FeedbackSegment>;

/** How the people who get reviews take them, over time. */
export function FeedbackPage() {
  const filters = useFilters();
  const { get } = filters;
  const { last, unit } = TIMES.find(({ value }) => value === get("time")) ?? QUARTER;
  const query = useApi<Feedback>("/reviews/feedback", {
    last,
    unit,
    zone: ZONE,
    by: SEGMENTS.find(({ value }) => value === get("by"))?.value,
    text: get("q"),
    severity: get("severity"),
    model: get("model"),
    reviewer: get("reviewer"),
  });
  const { models = [], reviewers = [] } = query.data ?? {};
  return (
    <Page title="Feedback">
      <PageHeader
        title="Feedback"
        description="How people take what auto review writes: what they fix, what they turn down and how they react. Only merged requests count, by when they were merged, because before that nobody can tell what will be fixed."
      />
      <OfArea area="reviews">
        <FilterRow>
          <Choice
            filters={filters}
            name="time"
            label="How far back"
            options={TIMES}
            standard={QUARTER.value}
          />
          <SearchBox filters={filters} label="Find by repository" />
          <Pick
            filters={filters}
            name="severity"
            label="Severity"
            all="Any severity"
            options={(Object.keys(SEVERITY_WORDS) as Severity[]).map((value) => ({
              value,
              label: SEVERITY_WORDS[value].label,
            }))}
          />
          <Pick
            filters={filters}
            name="model"
            label="Model"
            all="Any model"
            options={models.map((value) => ({ value, label: value }))}
          />
          <Pick
            filters={filters}
            name="reviewer"
            label="Instructions for the reviewer"
            all="Any instructions"
            options={reviewers.map(({ version, since }) => ({
              value: version,
              label: <Version since={since} />,
            }))}
          />
        </FilterRow>
        <Loaded query={query}>
          {(feedback) => <Report feedback={feedback} filters={filters} />}
        </Loaded>
      </OfArea>
    </Page>
  );
}

const Version = ({ since }: { since: string }) => (
  <>Since {formatDate(since, { year: "numeric" })}</>
);

/** The darkest is what auto review is for, and the red is what it should not do. */
const PARTS: (BarPart<Json<Tally>> & { text?: string })[] = [
  { label: "Fixed", value: ({ fixed }) => fixed, className: "bg-chart-1" },
  { label: "Agreed, not fixed", value: ({ agreed }) => agreed, className: "bg-chart-2" },
  {
    label: "No answer",
    value: ({ resolved, ignored }) => resolved + ignored,
    className: "bg-chart-3",
  },
  { label: "Turned down", value: ({ rejected }) => rejected, className: "bg-negative" },
];

const nameOf = (start: string, unit: FeedbackUnit) =>
  unit === "week"
    ? `Week of ${formatDay(start, { year: "numeric" })}`
    : formatDay(start, { weekday: "short", year: "numeric" });
const dayOf = ({ start }: Period) => formatDay(start);

function Report({
  feedback: { unit, periods, before, waiting, by, segments, objections, rejected, ...given },
  filters,
}: {
  feedback: Data;
  filters: Filters;
}) {
  const { get } = filters;
  const { reactions, overviews } = given;
  const now = addUp(periods);
  const later = waiting > 0 && (
    <p className="max-w-3xl text-muted-foreground">
      {count(waiting, "more finding")} {waiting === 1 ? "is" : "are"} on requests that are still
      open, or merged a moment ago.
    </p>
  );
  if (!now.findings)
    return (
      <>
        <Panel>
          <Nothing>
            {["q", "severity", "model", "reviewer"].some(get)
              ? "No finding on a merged request fits these filters."
              : "No request with a finding was merged in this time."}
          </Nothing>
        </Panel>
        {later}
      </>
    );
  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <Stats>
          <Stat
            label="Findings"
            value={formatNumber(now.findings)}
            hint={`on ${count(now.requests, "merged request")}`}
          />
          {(Object.keys(MEASURES) as Measure[]).map((measure) => (
            <Share key={measure} measure={measure} now={now} before={before} />
          ))}
        </Stats>
        {later}
      </div>
      <Bars
        title="What became of the findings"
        description={`By the ${unit} in which their request was merged. The code decides what is fixed, and not whether somebody resolved the thread.`}
        rows={periods}
        parts={PARTS}
        name={({ start }) => nameOf(start, unit)}
        mark={dayOf}
        more={[
          { label: "Resolved without a word", value: ({ resolved }) => formatNumber(resolved) },
          { label: "Merged requests", value: ({ requests }) => formatNumber(requests) },
        ]}
      />
      <Trends periods={periods} unit={unit} />
      <Segments segments={segments} by={by} filters={filters} />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-2">
        <Section title="Why they were turned down">
          <Panel>
            {objections.length ? (
              <ul className="divide-y">
                {objections.map(({ objection, findings }) => (
                  <li
                    key={objection}
                    className="grid grid-cols-[minmax(0,1fr)_6rem_2.5rem] items-center gap-3 px-4 py-2.5"
                  >
                    {OBJECTIONS[objection]}
                    <ShareBar share={findings / now.rejected} className="bg-negative" />
                    <span className={NUMBER}>{formatNumber(findings)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Nothing>Nobody turned one down.</Nothing>
            )}
          </Panel>
        </Section>
        <Section title="How people reacted">
          <Panel className="grid gap-3 p-4">
            {reactions.length ? (
              <span className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                {reactions.map((reaction) => (
                  <Emoji key={reaction.name} {...reaction} />
                ))}
              </span>
            ) : (
              <p>Nobody has reacted to a finding.</p>
            )}
            <p className="text-muted-foreground">
              {formatShare(now.reacted, now.findings)} of the findings got an emoji, and{" "}
              {formatShare(now.answered, now.findings)} got an answer.{" "}
              {overviews.good + overviews.bad > 0 &&
                `The overview comments got ${formatNumber(overviews.good)} thumbs up and ${formatNumber(overviews.bad)} down.`}
            </p>
          </Panel>
        </Section>
      </div>
      {rejected.length > 0 && (
        <Section
          title="The latest that were turned down"
          actions={
            <Link
              to={to.findings({
                outcome: "rejected",
                severity: get("severity"),
                model: get("model"),
                q: get("q"),
              })}
              className={TEXT_LINK}
            >
              All of them
            </Link>
          }
        >
          <Panel>
            <ul className="divide-y">
              {rejected.map((finding) => (
                <FindingCard key={finding.id} finding={finding}>
                  <div className="relative w-fit">
                    <RequestLink request={finding.review} />
                  </div>
                </FindingCard>
              ))}
            </ul>
          </Panel>
        </Section>
      )}
    </>
  );
}

/** One share of the findings, and how it was in the same time before. */
function Share({ measure, now, before }: { measure: Measure; now: Tally; before: Json<Tally> }) {
  const { label, part, better } = MEASURES[measure];
  const [mine, past] = [part(now), part(before)];
  const change = changeOf(mine, past);
  return (
    <Stat
      label={label}
      value={mine.of ? formatShare(mine.count, mine.of) : "–"}
      hint={
        <>
          {mine.of
            ? `${formatNumber(mine.count)} of ${formatNumber(mine.of)}${measure === "liked" ? " with thumbs" : ""}`
            : "No thumbs yet"}
          {change && (
            <span className="block">
              {change.clear ? (
                <span className={TONES[change.points > 0 === (better === "up") ? "good" : "bad"]}>
                  {change.points > 0 ? "Up" : "Down"} from {formatShare(past.count, past.of)}
                </span>
              ) : (
                `${formatShare(past.count, past.of)} before, too close to tell`
              )}
            </span>
          )}
        </>
      }
    />
  );
}

const TRENDS = ["fixed", "rejected", "liked"] as const satisfies Measure[];
const noon = (day: string) => Date.parse(day + "T12:00:00Z");
const stepName = ({ from, to }: Step, unit: FeedbackUnit) =>
  from === to
    ? nameOf(to, unit)
    : `${unit === "week" ? "Weeks of " : ""}${formatDay(from)} to ${formatDay(to, { year: "numeric" })}`;
const percent = (value: number) => `${Math.round(value)}%`;

/** The shares by themselves. The bars above also grow when there is more to review. */
function Trends({ periods, unit }: { periods: Period[]; unit: FeedbackUnit }) {
  const { size, steps } = inSteps(periods, unit);
  const x = { ...overTime(steps.map(({ to }) => noon(to))), title: "" };
  return (
    <ChartPanel
      title="Shares over time"
      description={`${size > 1 ? `By ${size} ${unit}s at a time, since one has few findings. ` : ""}Each has the range in which it could lie. Where two ranges overlap by much, the difference can be chance.`}
      table={(heading) => (
        <Table aria-labelledby={heading}>
          <Head>
            <Row>
              <Column>When</Column>
              {TRENDS.map((measure) => (
                <Column key={measure} className={NUMBER}>
                  {MEASURES[measure].label}
                </Column>
              ))}
            </Row>
          </Head>
          <Body>
            {steps.toReversed().map((step) => (
              <Row key={step.to}>
                <Cell className="whitespace-nowrap">{stepName(step, unit)}</Cell>
                {TRENDS.map((measure) => {
                  const part = MEASURES[measure].part(step);
                  const range = likely(part);
                  return (
                    <Cell key={measure} className={cn(NUMBER, "whitespace-nowrap")}>
                      {range ? percent(range.value) : "–"}
                      {range && (
                        <span className="text-muted-foreground">
                          {" "}
                          ({Math.round(range.low)}–{Math.round(range.high)})
                        </span>
                      )}
                    </Cell>
                  );
                })}
              </Row>
            ))}
          </Body>
        </Table>
      )}
    >
      {() => (
        <ul className="grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
          {TRENDS.map((measure) => {
            const { label, text, part } = MEASURES[measure];
            const points = steps.flatMap((step) => {
              const range = likely(part(step));
              return range ? [{ step, range, part: part(step) }] : [];
            });
            return (
              <li key={measure} className="grid grid-cols-[minmax(0,1fr)] content-between gap-3">
                <div className="grid gap-0.5">
                  <h3 className="font-medium">{label}</h3>
                  <p className="text-muted-foreground">{text}</p>
                </div>
                <Plot
                  name={`${label} over time`}
                  x={x}
                  y={{ ...PERCENT, title: "" }}
                  height={128}
                  lines={[points.map(({ step, range }) => ({ x: noon(step.to), y: range.value }))]}
                  dots={points.map(({ step, range, part: { count, of } }) => ({
                    x: noon(step.to),
                    y: range.value,
                    low: range.low,
                    high: range.high,
                    name: stepName(step, unit),
                    facts: [
                      {
                        value: percent(range.value),
                        label: `or between ${percent(range.low)} and ${percent(range.high)}`,
                      },
                      { value: formatNumber(count), label: `of ${formatNumber(of)}` },
                    ],
                  }))}
                />
              </li>
            );
          })}
        </ul>
      )}
    </ChartPanel>
  );
}

function SegmentName({ by, segment: { key, since } }: { by: SegmentBy; segment: Segment }) {
  if (key === null) return <span className="text-muted-foreground">Not known</span>;
  if (by === "severity") return <SeverityMark severity={key as Severity} />;
  if (by === "project") return <Slug>{key}</Slug>;
  if (by === "model") return <Model model={key} />;
  return <Version since={since} />;
}

const ABOUT = `Choose one to see only that. Shares of fewer than ${FEW} findings are pale, because they say little.`;

/** Whether auto review does better at some of it than at the rest. */
function Segments({
  segments: { rows, total },
  by,
  filters,
}: {
  segments: Data["segments"];
  /** What the rows are, which is not yet what was just chosen while that is on its way. */
  by: SegmentBy;
  filters: Filters;
}) {
  const { filter } = SEGMENTS.find(({ value }) => value === by)!;
  const models = by === "model" ? rows.filter(({ key }) => key !== null) : [];
  const against = models.find(({ key }) => key === filters.get("against"));
  /** The model that one is compared with. The latest is first. */
  const other = (segment: Segment) => {
    const at = models.indexOf(segment);
    if (at < 0 || segment === against) return undefined;
    return against ?? models[at + 1];
  };
  return (
    <Section
      title="Compare"
      description={
        by === "model" ? (
          <>
            Each model over all the time it was in use, up to half a year, whatever time is chosen
            above. The work and the instructions can have changed as well.{" "}
            <Link to={to.experiments()} className={TEXT_LINK}>
              Experiments
            </Link>{" "}
            try models on the same requests.
          </>
        ) : (
          ABOUT
        )
      }
      actions={
        <FilterRow>
          {models.length > 1 && (
            <Pick
              filters={filters}
              name="against"
              label="Compare models with"
              all="Against the one before"
              options={models.map(({ key }) => ({ value: key!, label: `Against ${key}` }))}
            />
          )}
          <Choice
            filters={filters}
            name="by"
            label="Compare by"
            options={SEGMENTS}
            standard="model"
          />
        </FilterRow>
      }
    >
      <Panel>
        <Table aria-label="Compare">
          <Head>
            <Row>
              <Column>{SEGMENTS.find(({ value }) => value === by)!.label}</Column>
              <Column className={NUMBER}>Findings</Column>
              <Column className="w-1/4 max-md:hidden">What became of them</Column>
              {(Object.keys(MEASURES) as Measure[]).map((measure) => (
                <Column key={measure} className={NUMBER}>
                  <Explained text={MEASURES[measure].text}>{MEASURES[measure].label}</Explained>
                </Column>
              ))}
            </Row>
          </Head>
          <Body>
            {rows.map((segment) => (
              <Row key={segment.key ?? ""}>
                <Cell>
                  {segment.key === null || filters.get(filter) === segment.key ? (
                    <SegmentName by={by} segment={segment} />
                  ) : (
                    <button
                      type="button"
                      onClick={() => filters.set({ [filter]: segment.key! })}
                      className={cn(LINK, "cursor-pointer text-left")}
                    >
                      <SegmentName by={by} segment={segment} />
                    </button>
                  )}
                  {by === "model" && (
                    <p className="whitespace-nowrap text-muted-foreground">
                      <Span {...segment} />
                    </p>
                  )}
                </Cell>
                <Cell className={NUMBER}>{formatNumber(segment.findings)}</Cell>
                <Cell className="max-md:hidden">
                  <span aria-hidden="true" className="flex h-5 items-center gap-0.5">
                    {PARTS.map(({ label, value, className }) =>
                      value(segment) ? (
                        <span
                          key={label}
                          title={`${label}: ${formatNumber(value(segment))}`}
                          className={cn("h-2 min-w-0.5", className)}
                          style={{ width: `${(value(segment) / segment.findings) * 100}%` }}
                        />
                      ) : null,
                    )}
                  </span>
                </Cell>
                {(Object.keys(MEASURES) as Measure[]).map((measure) => (
                  <Cell key={measure} className={cn(NUMBER, "whitespace-nowrap")}>
                    <Percent part={MEASURES[measure].part(segment)} />
                    <Against measure={measure} now={segment} other={other(segment)} />
                  </Cell>
                ))}
              </Row>
            ))}
          </Body>
        </Table>
        {total > rows.length && (
          <p className="border-t px-4 py-2 text-muted-foreground">
            The {rows.length} with the most findings, of {formatNumber(total)}.
          </p>
        )}
      </Panel>
    </Section>
  );
}

/** From when to when a model wrote findings. */
function Span({ since, until }: Segment) {
  const [from, to] = [since, until].map((at) => formatDate(at, { year: "numeric" }));
  return from === to ? from : `${formatDate(since)} to ${to}`;
}

/** How much better or worse a model does than another. */
function Against({ measure, now, other }: { measure: Measure; now: Segment; other?: Segment }) {
  if (!other) return null;
  const { part, better } = MEASURES[measure];
  const past = part(other);
  const change = changeOf(part(now), past);
  if (!change) return null;
  const { points, clear } = change;
  const by = `${points > 0 ? "+" : "−"}${Math.abs(points)}`;
  return (
    <span
      title={`${formatShare(past.count, past.of)} with ${other.key}`}
      className={cn(
        "block",
        clear ? TONES[points > 0 === (better === "up") ? "good" : "bad"] : "text-muted-foreground",
      )}
    >
      {clear ? `${by} points` : points ? `${by}, may be chance` : "no change"}
    </span>
  );
}

const Percent = ({ part: { count, of } }: { part: Part }) => (
  <span title={`${count} of ${of}`} className={cn(of < FEW && "text-muted-foreground")}>
    {of ? formatShare(count, of) : "–"}
  </span>
);
