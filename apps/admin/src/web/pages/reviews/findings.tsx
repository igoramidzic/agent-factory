import type {
  FindingOutcome,
  FindingRow,
  FindingSort,
  FindingWeek,
  Severity,
} from "../../../server/reviews";
import type { Listed } from "../../../server/http";
import { Bars, type Part } from "@/components/bars";
import { RequestLink } from "@/components/code";
import { FilterRow, Paged, Pick, SearchBox } from "@/components/filters";
import { FindingCard } from "@/components/finding";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { useApi, type Json } from "@/lib/api";
import { count, formatDay, formatNumber, formatShare } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { ZONE } from "@/lib/zone";
import { OUTCOME_WORDS, SEVERITY_WORDS } from "@/lib/words";

const WEEKS = 12;
const SORTS: { value: FindingSort; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "bad", label: "Most thumbs down first" },
  { value: "good", label: "Most thumbs up first" },
];

/** What became of the findings, and with that whether auto review is of use. */
export function FindingsPage() {
  const filters = useFilters();
  const { get, skip } = filters;
  const weeks = useApi<FindingWeek[]>("/reviews/weeks", { weeks: WEEKS, zone: ZONE });
  const list = useApi<Listed<FindingRow>>("/reviews/findings", {
    text: get("q"),
    severity: get("severity"),
    outcome: get("outcome"),
    sort: get("sort"),
    skip,
  });
  const narrowed = ["q", "severity", "outcome"].some(get);
  return (
    <Page title="Findings">
      <PageHeader
        title="Findings"
        description="What auto review wrote on requests, and what people made of it. Many dismissed findings or thumbs down mean that it talks too much or is wrong."
      />
      <OfArea area="reviews">
        <Loaded query={weeks}>{(weeks) => <Outcomes weeks={weeks} />}</Loaded>
        <Section
          title="All findings"
          actions={
            <FilterRow>
              <SearchBox filters={filters} label="Find by title, file or repository" />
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
                name="outcome"
                label="What became of it"
                all="Any outcome"
                options={(Object.keys(OUTCOME_WORDS) as FindingOutcome[]).map((value) => ({
                  value,
                  label: OUTCOME_WORDS[value].label,
                }))}
              />
              <Pick filters={filters} name="sort" label="Order" options={SORTS} />
            </FilterRow>
          }
        >
          <Loaded query={list}>
            {({ total, rows }) => (
              <Paged
                filters={filters}
                total={total}
                shown={rows.length}
                none={
                  <Nothing>
                    {narrowed
                      ? "No finding fits these filters."
                      : "Auto review has found nothing yet."}
                  </Nothing>
                }
              >
                {narrowed && (
                  <p className="border-b px-4 py-2 text-muted-foreground">
                    {count(total, "finding")}
                  </p>
                )}
                <ul className="divide-y">
                  {rows.map((finding) => (
                    <FindingCard key={finding.id} finding={finding} outcome={finding.outcome}>
                      <div className="relative w-fit">
                        <RequestLink request={finding.review} />
                      </div>
                    </FindingCard>
                  ))}
                </ul>
              </Paged>
            )}
          </Loaded>
        </Section>
      </OfArea>
    </Page>
  );
}

type Week = Json<FindingWeek>;

/** Darkest is what auto review is for. */
const PARTS: Part<Week>[] = [
  { label: "Fixed", value: ({ fixed }) => fixed, className: "bg-chart-1" },
  { label: "Dismissed", value: ({ dismissed }) => dismissed, className: "bg-chart-2" },
  {
    label: "Open, or left open",
    value: ({ open, left }) => open + left,
    className: "bg-chart-3",
  },
];

function Outcomes({ weeks }: { weeks: Week[] }) {
  const sum = (of: (week: Week) => number) => weeks.reduce((sum, week) => sum + of(week), 0);
  const [fixed, dismissed, open, left, good, bad] = [
    sum(({ fixed }) => fixed),
    sum(({ dismissed }) => dismissed),
    sum(({ open }) => open),
    sum(({ left }) => left),
    sum(({ good }) => good),
    sum(({ bad }) => bad),
  ];
  const all = fixed + dismissed + open + left;
  if (!all) return null;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <Stats>
        <Stat label={`Findings in ${WEEKS} weeks`} value={formatNumber(all)} />
        <Stat
          label="Fixed"
          value={formatShare(fixed, all)}
          hint={`${formatNumber(fixed)} settled by a commit`}
        />
        <Stat
          label="Dismissed"
          value={formatShare(dismissed, all)}
          hint={`${formatNumber(dismissed)} resolved without one`}
        />
        <Stat
          label="Left open"
          value={formatShare(left, all)}
          hint={`${formatNumber(left)} never settled`}
        />
        <Stat
          label="Thumbs up"
          value={good + bad ? formatShare(good, good + bad) : "–"}
          hint={
            good + bad ? `${formatNumber(good)} up, ${formatNumber(bad)} down` : "No reactions yet"
          }
        />
      </Stats>
      <Bars
        title="Findings by week"
        description="By the week in which they were written, and what has become of them since."
        rows={weeks}
        parts={PARTS}
        name={({ week }) => `Week of ${formatDay(week, { year: "numeric" })}`}
        mark={({ week }) => formatDay(week)}
      />
    </div>
  );
}
