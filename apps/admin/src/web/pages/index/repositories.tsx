import type { Listed } from "../../../server/http";
import type {
  RepositoryRow,
  RepositorySort,
  RepositoryState,
} from "../../../server/codebase-index/repositories";
import type { IndexState } from "../../../server/codebase-index/runs";
import { Link } from "react-router";
import { LINK, RepositoryLink } from "@/components/code";
import { FilterRow, Paged, Pick, SearchBox } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader } from "@/components/page";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { useApi } from "@/lib/api";
import { count, formatNumber, plain } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { to } from "@/lib/links";
import { REPOSITORY_WORDS } from "@/lib/words";

const SORTS: { value: RepositorySort; label: string }[] = [
  { value: "usedBy", label: "Most used first" },
  { value: "uses", label: "Uses most first" },
  { value: "name", label: "By name" },
  { value: "files", label: "Largest first" },
  { value: "read", label: "Read last first" },
];
const STATES: RepositoryState[] = ["failed", "waiting", "unread", "current", "empty"];

export function RepositoriesPage() {
  const filters = useFilters();
  const { get, skip } = filters;
  const list = useApi<Listed<RepositoryRow>>("/index/repositories", {
    text: get("q"),
    group: get("group"),
    language: get("language"),
    state: get("state"),
    sort: get("sort"),
    skip,
  });
  const { data: choices } = useApi<{
    groups: { name: string; count: number }[];
    languages: { name: string; count: number }[];
  }>("/index/filters");
  const narrowed = ["q", "group", "language", "state"].some(get);
  return (
    <Page title="Repositories">
      <PageHeader
        title="Repositories"
        description={
          <>
            What the codebase index knows: each repository, what it uses and who uses it. Chats look
            things up here before they open one. <IndexAge />
          </>
        }
      />
      <OfArea area="index">
        <FilterRow>
          <SearchBox filters={filters} label="Find by name or description" />
          {!!choices?.groups.length && (
            <Pick
              filters={filters}
              name="group"
              label="Group"
              all="All groups"
              options={choices.groups.map(({ name, count }) => ({
                value: name,
                label: name,
                count,
              }))}
            />
          )}
          {!!choices?.languages.length && (
            <Pick
              filters={filters}
              name="language"
              label="Language"
              all="All languages"
              options={choices.languages.map(({ name, count }) => ({
                value: name,
                label: name,
                count,
              }))}
            />
          )}
          <Pick
            filters={filters}
            name="state"
            label="State"
            all="Any state"
            options={STATES.map((state) => ({
              value: state,
              label: REPOSITORY_WORDS[state].label,
            }))}
          />
          <Pick filters={filters} name="sort" label="Order" options={SORTS} />
        </FilterRow>
        <Loaded query={list}>
          {({ total, rows }) => (
            <Paged
              filters={filters}
              total={total}
              shown={rows.length}
              none={
                narrowed ? (
                  <Nothing>No repository fits these filters.</Nothing>
                ) : (
                  <Nothing>
                    The index is empty. A run fills it: see{" "}
                    <Link to={to.runs} className="text-foreground underline underline-offset-4">
                      Runs
                    </Link>
                    .
                  </Nothing>
                )
              }
            >
              <Table>
                <Head>
                  <Row>
                    <Column>
                      {narrowed ? count(total, "repository", "repositories") : "Repository"}
                    </Column>
                    <Column className={NUMBER}>Used by</Column>
                    <Column className={NUMBER}>Uses</Column>
                    <Column className={`${NUMBER} max-lg:hidden`}>Files</Column>
                    <Column className="pl-6 max-md:hidden">Read</Column>
                  </Row>
                </Head>
                <Body>
                  {rows.map((row) => (
                    <Row key={row.id}>
                      <Cell className="w-full max-w-0">
                        <RepositoryLink repository={row} row />
                        <p className="mt-0.5 line-clamp-2 pl-6 text-muted-foreground md:line-clamp-1">
                          {plain(row.about)}
                        </p>
                        {row.state !== "current" && (
                          <div className="mt-1 pl-6">
                            <State word={REPOSITORY_WORDS[row.state]} />
                            {row.failure && (
                              <p className="[overflow-wrap:anywhere] text-muted-foreground">
                                {row.failure}
                              </p>
                            )}
                          </div>
                        )}
                      </Cell>
                      <Cell className={NUMBER}>{formatNumber(row.usedBy)}</Cell>
                      <Cell className={NUMBER}>{formatNumber(row.uses)}</Cell>
                      <Cell className={`${NUMBER} max-lg:hidden`}>{formatNumber(row.files)}</Cell>
                      <Cell className="pl-6 text-muted-foreground max-md:hidden">
                        <Ago at={row.readAt} />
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

/** How far one can trust what the page says. */
function IndexAge() {
  const { data } = useApi<IndexState | null>("/index");
  if (!data?.read) return null;
  return (
    <Link to={to.runs} className={`${LINK} text-foreground`}>
      {data.running ? (
        "A run is in progress."
      ) : (
        <>
          Up to date as of <Ago at={data.asOf} />.
        </>
      )}
    </Link>
  );
}
