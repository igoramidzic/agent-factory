import type { SharedKind } from "@af/core";
import { useSearchParams } from "react-router";
import type { Listed, NameOverview, NamePlaceRow, Role } from "@af/admin-api";
import { Evidence, KindIcon, RepositoryLink } from "@/components/code";
import { FilterRow, Paged, Pick, SearchBox } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Intro, Nothing, Page } from "@/components/page";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import { Written } from "@/components/written";
import { useApi, type Json } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { count } from "@/lib/format";
import { KINDS } from "@/lib/index-words";

const ROLES: Record<Role, string> = { provides: "Defines it", uses: "Uses it" };

export function NamePage() {
  const [params] = useSearchParams();
  const kind = params.get("kind") as SharedKind;
  const key = params.get("key") ?? "";
  const query = useApi<NameOverview>("/index/name", { kind, key }, { keep: false });
  return (
    <Page
      title={query.data?.name ?? "Name"}
      icon={query.data && <KindIcon kind={kind} className="[&_svg]:size-4" />}
      note={
        query.data && (
          <>
            {KINDS[kind].text}
            {query.data.repositories > 1 &&
              " Repositories that have nothing to do with each other can have the same name."}
          </>
        )
      }
    >
      <Loaded query={query} single>
        {(name) => <Name key={`${kind} ${key}`} name={name} />}
      </Loaded>
    </Page>
  );
}

function Name({ name: { kind, key, name, repositories, versions } }: { name: Json<NameOverview> }) {
  const filters = useFilters();
  const words = KINDS[kind];
  const query = useApi<Listed<NamePlaceRow>>("/index/name/places", {
    kind,
    key,
    text: filters.get("q"),
    version: filters.get("version"),
    skip: filters.skip,
  });
  return (
    <>
      <Intro>
        {words.one}. {count(repositories, "repository has", "repositories have")} it in the code.
      </Intro>
      {repositories > 1 && (
        <FilterRow>
          <SearchBox filters={filters} label="Find a repository" />
          {versions.length > 1 && (
            <Pick
              filters={filters}
              name="version"
              label={words.version ?? "How"}
              all={words.version ? `Any ${words.version.toLowerCase()}` : "Used in any way"}
              options={versions.map(({ detail, count }) => ({
                value: detail,
                label: detail,
                count,
              }))}
            />
          )}
        </FilterRow>
      )}
      <Loaded query={query}>
        {({ total, rows }) => {
          const details = rows.some(({ detail }) => detail);
          return (
            <Paged
              filters={filters}
              total={total}
              shown={rows.length}
              none={<Nothing>No repository fits these filters.</Nothing>}
            >
              <Table>
                <Head>
                  <Row>
                    <Column className="md:w-2/5">Repository</Column>
                    <Column>What it does</Column>
                    {details && (
                      <Column className="md:w-1/6">{KINDS[kind].version ?? "How"}</Column>
                    )}
                    <Column className="max-md:hidden">In the code</Column>
                  </Row>
                </Head>
                <Body>
                  {rows.map((row) => (
                    <Row key={`${row.repository.id} ${row.role} ${row.name} ${row.detail}`}>
                      <Cell className="min-w-44">
                        <RepositoryLink repository={row.repository} />
                        {row.name !== name && (
                          <p className="pl-6 text-muted-foreground">
                            as <Written>{row.name}</Written>
                          </p>
                        )}
                        <div className="pl-6 md:hidden">
                          <Evidence repository={row.repository} link={row} most={2} />
                        </div>
                      </Cell>
                      <Cell className="whitespace-nowrap">{ROLES[row.role]}</Cell>
                      {details && (
                        <Cell className="min-w-24 [overflow-wrap:anywhere]">
                          {row.detail || <span className="text-muted-foreground">–</span>}
                        </Cell>
                      )}
                      <Cell className="max-md:hidden">
                        <Evidence repository={row.repository} link={row} most={2} />
                      </Cell>
                    </Row>
                  ))}
                </Body>
              </Table>
            </Paged>
          );
        }}
      </Loaded>
    </>
  );
}
