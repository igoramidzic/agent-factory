import type { SharedKind } from "@af/core";
import { Link } from "react-router";
import type { Origin } from "../../../server/codebase-index/browser";
import type { NamedEnd, NameList } from "../../../server/codebase-index/names";
import { EndOf, NameLink, RepositoryLink } from "@/components/code";
import { Choice, FilterRow, Paged, Pick, SearchBox } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader } from "@/components/page";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { useApi } from "@/lib/api";
import { count } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { ALL_KINDS, KINDS } from "@/lib/words";

const ORIGINS: Record<Origin, { label: string; text: string }> = {
  here: {
    label: "From these repositories",
    text: "Packages, endpoints, services, topics, tables and images that tie repositories together: one provides a name, and others use it. This is how the index knows who depends on whom.",
  },
  elsewhere: {
    label: "From elsewhere",
    text: "What the repositories use and none of them provides, such as public packages. Search for one to see who uses it, and in which versions.",
  },
};

export function NamesPage() {
  const filters = useFilters();
  const { get, set, skip } = filters;
  const kind = get("kind") as SharedKind | undefined;
  const from: Origin = get("from") === "elsewhere" ? "elsewhere" : "here";
  const other: Origin = from === "here" ? "elsewhere" : "here";
  const query = useApi<NameList>("/index/names", { text: get("q"), kind, from, skip });
  const narrowed = ["q", "kind"].some(get);
  const versions = !kind || !!KINDS[kind]?.version;
  const { data } = query;
  return (
    <Page title="Shared names">
      <PageHeader
        title="Shared names"
        description={(kind && KINDS[kind]?.text) ?? ORIGINS[from].text}
      />
      <OfArea area="index">
        <FilterRow>
          <SearchBox filters={filters} label="Find a name" />
          <Choice
            filters={filters}
            name="from"
            label="Where it comes from"
            options={(["here", "elsewhere"] as const).map((value) => ({
              value,
              label: ORIGINS[value].label,
              count: data?.[value],
            }))}
          />
          <Pick
            filters={filters}
            name="kind"
            label="Kind"
            all="All kinds"
            options={ALL_KINDS.map((kind) => ({ value: kind, label: KINDS[kind].many }))}
          />
        </FilterRow>
        <Loaded query={query}>
          {({ rows, ...counts }) => (
            <Paged
              filters={filters}
              total={counts[from]}
              shown={rows.length}
              none={
                counts[other] ? (
                  <Nothing>
                    {from === "here"
                      ? "None of the repositories provides such a name. "
                      : "All such names come from these repositories. "}
                    <button
                      type="button"
                      onClick={() => set({ from: other === "here" ? undefined : other })}
                      className="text-foreground underline underline-offset-4"
                    >
                      Show {count(counts[other], "name")}{" "}
                      {other === "here" ? "from them" : "from elsewhere"}
                    </button>
                  </Nothing>
                ) : narrowed ? (
                  <Nothing>No name fits these filters.</Nothing>
                ) : (
                  <Nothing>
                    The index has no names yet. A run finds them: see{" "}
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
                    <Column>{narrowed ? count(counts[from], "name") : "Name"}</Column>
                    {from === "here" && <Column className="max-md:hidden">Provided by</Column>}
                    <Column>Used by</Column>
                    {versions && <Column className={`${NUMBER} max-md:hidden`}>Versions</Column>}
                  </Row>
                </Head>
                <Body>
                  {rows.map((row) => (
                    <Row key={`${row.kind} ${row.key}`}>
                      <Cell className={cn("min-w-40", from === "here" ? "md:w-2/5" : "md:w-1/2")}>
                        <NameLink name={row} row />
                        {from === "here" && <Provider end={row.provides} />}
                      </Cell>
                      {from === "here" && (
                        <Cell className="w-[28%] max-md:hidden">
                          <EndOf end={row.provides} none="Nobody in the index" />
                        </Cell>
                      )}
                      <Cell>
                        <EndOf end={row.uses} none="Nobody" />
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

/** Where there is no room for a column of its own. */
const Provider = ({ end }: { end: NamedEnd }) => (
  <div className="mt-0.5 flex gap-1.5 pl-6 text-muted-foreground md:hidden">
    from
    {end.one ? (
      <RepositoryLink repository={end.one} className="font-normal" />
    ) : (
      count(end.count, "repository", "repositories")
    )}
  </div>
);
