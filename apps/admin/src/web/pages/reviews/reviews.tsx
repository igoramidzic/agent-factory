import type { Listed, ReviewFilter, ReviewRow } from "@af/admin-api";
import { Model } from "@/components/chat-bits";
import { RequestLink } from "@/components/code";
import { Choice, FilterRow, Paged, SearchBox } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader } from "@/components/page";
import { FindingCounts, Reactions, Reason } from "@/components/review-bits";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Checkbox } from "@/components/ui/checkbox";
import { useApi } from "@/lib/api";
import { count } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { to } from "@/lib/links";
import { REVIEW_WORDS } from "@/lib/words";

const FILTERS: { value: ReviewFilter | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "findings", label: "With findings" },
  { value: "clean", label: "Without" },
  { value: "failed", label: "Failed" },
  { value: "skipped", label: "Not reviewed" },
  { value: "waiting", label: "In the queue" },
];

export function ReviewsPage() {
  const filters = useFilters();
  const { get, skip } = filters;
  const project = get("project");
  const query = useApi<Listed<ReviewRow>>(
    "/reviews",
    { text: get("q"), filter: get("filter"), project, open: get("open"), skip },
    { every: filters.page === 1 ? 10_000 : false },
  );
  const narrowed = ["q", "filter", "project", "open"].some(get);
  return (
    <Page title="Reviews">
      <PageHeader
        title={project ? `Reviews in ${project}` : "Reviews"}
        description="Every request that auto review knows, with the last thing that happened to it: what it found, or why it did not review it. Requests that were merged or closed stay here for half a year."
        above={project ? { label: "Reviews", to: to.reviews() } : undefined}
      />
      <OfArea area="reviews">
        <FilterRow>
          <SearchBox filters={filters} label="Find by repository, number or author" />
          <Choice filters={filters} name="filter" label="Which reviews" options={FILTERS} />
          <label className="flex h-8 cursor-pointer items-center gap-2 px-1">
            <Checkbox
              checked={!!get("open")}
              onCheckedChange={(on) => filters.set({ open: on === true ? "true" : undefined })}
            />
            Only open requests
          </label>
        </FilterRow>
        <Loaded query={query}>
          {({ total, rows }) => (
            <Paged
              filters={filters}
              total={total}
              shown={rows.length}
              none={
                <Nothing>
                  {narrowed
                    ? "No request fits these filters."
                    : "Auto review has not met a request yet. It looks about once a minute."}
                </Nothing>
              }
            >
              <Table>
                <Head>
                  <Row>
                    <Column>{narrowed ? count(total, "request") : "Request"}</Column>
                    <Column>State</Column>
                    <Column className="max-md:hidden">Findings</Column>
                    <Column className="max-lg:hidden">Reactions</Column>
                    <Column className="max-xl:hidden">Model</Column>
                    <Column className="max-sm:hidden">When</Column>
                  </Row>
                </Head>
                <Body>
                  {rows.map((row) => (
                    <Row key={row.id}>
                      <Cell className="min-w-44">
                        <RequestLink request={row} />
                        <p className="pl-6 text-muted-foreground">
                          {[row.author && `by ${row.author}`, row.closed && "closed"]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                        <div className="pl-6 md:hidden">
                          {row.status === "done" && <FindingCounts {...row} />}
                        </div>
                      </Cell>
                      <Cell>
                        <State word={REVIEW_WORDS[row.status]} />
                        {row.reason && (
                          <div className="text-muted-foreground">
                            <Reason reason={row.reason} />
                          </div>
                        )}
                      </Cell>
                      <Cell className="max-md:hidden">
                        {row.status === "done" ||
                        row.fixed + row.dismissed + row.open.high + row.open.medium + row.open.low >
                          0 ? (
                          <FindingCounts {...row} />
                        ) : null}
                      </Cell>
                      <Cell className="max-lg:hidden">
                        <Reactions {...row} />
                      </Cell>
                      <Cell className="text-muted-foreground max-xl:hidden">
                        {row.model && <Model model={row.model} />}
                      </Cell>
                      <Cell className="text-muted-foreground max-sm:hidden">
                        <Ago at={row.at} />
                      </Cell>
                    </Row>
                  ))}
                </Body>
              </Table>
            </Paged>
          )}
        </Loaded>
      </OfArea>
    </Page>
  );
}
