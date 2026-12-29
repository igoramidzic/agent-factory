import type { SharedKind } from "@af/core";
import { Link } from "react-router";
import type { Listed, ListedName } from "@af/admin-api";
import { NameLink, RepositoryLink, TEXT_LINK } from "@/components/code";
import { FilterRow, Paged, Pick, SearchBox } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader } from "@/components/page";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { useApi } from "@/lib/api";
import { count } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { to } from "@/lib/links";
import { ALL_KINDS, KINDS } from "@/lib/words";

export function NamesPage() {
  const filters = useFilters();
  const { get, skip } = filters;
  const kind = get("kind") as SharedKind | undefined;
  const query = useApi<Listed<ListedName>>("/index/names", { text: get("q"), kind, skip });
  const narrowed = ["q", "kind"].some(get);
  const versions = !kind || !!KINDS[kind]?.version;
  return (
    <Page title="Names">
      <PageHeader
        title="Names"
        description={
          (kind && KINDS[kind]?.text) ??
          "Packages, endpoints, services, topics, tables and images that the code names. Search for one to see which repositories have it, and in which versions."
        }
      />
      <OfArea area="index">
        <FilterRow>
          <SearchBox filters={filters} label="Find a name" />
          <Pick
            filters={filters}
            name="kind"
            label="Kind"
            all="All kinds"
            options={ALL_KINDS.map((kind) => ({ value: kind, label: KINDS[kind].many }))}
          />
        </FilterRow>
        <Loaded query={query}>
          {({ total, rows }) => (
            <Paged
              filters={filters}
              total={total}
              shown={rows.length}
              none={
                narrowed ? (
                  <Nothing>No name fits these filters.</Nothing>
                ) : (
                  <Nothing>
                    The index has no names yet. A run finds them: see{" "}
                    <Link to={to.runs} className={TEXT_LINK}>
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
                    <Column>{narrowed ? count(total, "name") : "Name"}</Column>
                    <Column>In the code of</Column>
                    {versions && <Column className={`${NUMBER} max-md:hidden`}>Versions</Column>}
                  </Row>
                </Head>
                <Body>
                  {rows.map((row) => (
                    <Row key={`${row.kind} ${row.key}`}>
                      <Cell className="min-w-40 md:w-1/2">
                        <NameLink name={row} row />
                      </Cell>
                      <Cell>
                        {row.one ? (
                          <RepositoryLink repository={row.one} className="font-normal" />
                        ) : (
                          count(row.repositories, "repository", "repositories")
                        )}
                      </Cell>
                      {versions && (
                        <Cell className={`${NUMBER} max-md:hidden`}>
                          {(KINDS[row.kind].version && row.versions) || ""}
                        </Cell>
                      )}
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
