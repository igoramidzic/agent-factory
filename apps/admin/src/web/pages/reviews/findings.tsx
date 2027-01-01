import type { FindingList, FindingSort } from "@af/admin-api";
import { modelNames } from "@af/core/model-name";
import { RequestLink } from "@/components/code";
import { FilterRow, optionsOf, Paged, Pick, SearchBox } from "@/components/filters";
import { FindingCard } from "@/components/finding";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, Section } from "@/components/page";
import { useApi } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { count } from "@/lib/format";
import { OUTCOME_WORDS, SEVERITY_WORDS } from "@/lib/review-words";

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
                options={optionsOf(SEVERITY_WORDS)}
              />
              <Pick
                filters={filters}
                name="outcome"
                label="What became of it"
                all="Any outcome"
                options={optionsOf(OUTCOME_WORDS)}
              />
              <Pick
                filters={filters}
                name="model"
                label="Model"
                all="Any model"
                options={[...modelNames(list.data?.models ?? [])].map(([value, label]) => ({
                  value,
                  label,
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
