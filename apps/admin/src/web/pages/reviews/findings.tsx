import type { FindingList, FindingOutcome, FindingSort, Severity } from "@af/admin-api";
import { Link } from "react-router";
import { RequestLink, TEXT_LINK } from "@/components/code";
import { FilterRow, Paged, Pick, SearchBox } from "@/components/filters";
import { FindingCard } from "@/components/finding";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader, Section } from "@/components/page";
import { useApi } from "@/lib/api";
import { count } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { to } from "@/lib/links";
import { OUTCOME_WORDS, SEVERITY_WORDS } from "@/lib/words";

const SORTS: { value: FindingSort; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "bad", label: "Most thumbs down first" },
  { value: "good", label: "Most thumbs up first" },
];

/** Everything that auto review wrote, with what became of it. */
export function FindingsPage() {
  const filters = useFilters();
  const { get, skip } = filters;
  const list = useApi<FindingList>("/reviews/findings", {
    text: get("q"),
    severity: get("severity"),
    outcome: get("outcome"),
    model: get("model"),
    sort: get("sort"),
    skip,
  });
  const narrowed = ["q", "severity", "outcome", "model"].some(get);
  return (
    <Page title="Findings">
      <PageHeader
        title="Findings"
        description={
          <>
            What auto review wrote on requests, and what people made of each.{" "}
            <Link to={to.feedback} className={TEXT_LINK}>
              Feedback
            </Link>{" "}
            sums it up over time.
          </>
        }
      />
      <OfArea area="reviews">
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
              <Pick
                filters={filters}
                name="model"
                label="Model"
                all="Any model"
                options={(list.data?.models ?? []).map((value) => ({ value, label: value }))}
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
                    <FindingCard key={finding.id} finding={finding}>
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
