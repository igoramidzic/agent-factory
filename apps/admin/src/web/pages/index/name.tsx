import type { SharedKind } from "@af/core";
import { useSearchParams } from "react-router";
import type { NameOverview, Role } from "../../../server/codebase-index/browser";
import type { NameEndRow } from "../../../server/codebase-index/names";
import type { Listed } from "../../../server/http";
import { Evidence, KindIcon, RepositoryLink } from "@/components/code";
import { FilterRow, Paged, Pick, SearchBox } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import { Written } from "@/components/written";
import { useApi, type Json } from "@/lib/api";
import { count, formatNumber } from "@/lib/format";
import { useFilters, type Filters } from "@/lib/filters";
import { to } from "@/lib/links";
import { KINDS } from "@/lib/words";

const above = (kind: SharedKind) => ({ label: "Shared names", to: to.names({ kind }) });

export function NamePage() {
  const [params] = useSearchParams();
  const kind = params.get("kind") as SharedKind;
  const key = params.get("key") ?? "";
  const query = useApi<NameOverview>("/index/name", { kind, key }, { keep: false });
  return (
    <Page title={query.data?.name ?? "Shared name"}>
      <Loaded query={query} above={above(kind)}>
        {(name) => <Name key={`${kind} ${key}`} name={name} />}
      </Loaded>
    </Page>
  );
}

function Name({ name }: { name: Json<NameOverview> }) {
  const { kind, provides, uses, versions, common } = name;
  const providers = useFilters("from");
  const users = useFilters();
  const words = KINDS[kind];
  const version = versions.length > 1 && (
    <Pick
      filters={users}
      name="version"
      label={words.version ?? "How"}
      all={words.version ? `Any ${words.version.toLowerCase()}` : "Used in any way"}
      options={versions.map(({ detail, count }) => ({ value: detail, label: detail, count }))}
    />
  );
  return (
    <>
      <PageHeader
        above={above(kind)}
        title={
          <span className="flex items-start gap-2.5">
            <KindIcon kind={kind} className="mt-1 [&_svg]:size-5" />
            <Written className="text-lg">{name.name}</Written>
          </span>
        }
        description={
          <>
            {words.one}. {words.text}
          </>
        }
      />
      {common && (
        <p className="max-w-3xl border-l-2 border-warning pl-3">
          {count(provides, "repository provides", "repositories provide")} it, so it does not tell
          which of them somebody uses. The index lists it and ties nobody together by it.
        </p>
      )}
      <Section
        title={
          <>
            Provided by <Count of={provides} />
          </>
        }
      >
        {provides ? (
          <Ends name={name} role="provides" filters={providers} />
        ) : (
          <Panel>
            <Nothing>
              None of the repositories in the index provides it. It comes from elsewhere, or its
              repository is not among those that the index reads.
            </Nothing>
          </Panel>
        )}
      </Section>
      <Section
        title={
          <>
            Used by <Count of={uses} />
          </>
        }
        actions={
          uses > 1 && (
            <FilterRow>
              <SearchBox filters={users} label="Find a repository" className="sm:w-56" />
              {version}
            </FilterRow>
          )
        }
      >
        {uses ? (
          <Ends
            name={name}
            role="uses"
            filters={users}
            text={users.get("q")}
            version={users.get("version")}
          />
        ) : (
          <Panel>
            <Nothing>No other repository uses it, as far as the code shows.</Nothing>
          </Panel>
        )}
      </Section>
    </>
  );
}

const Count = ({ of }: { of: number }) => (
  <span className="font-normal text-muted-foreground tabular-nums">{formatNumber(of)}</span>
);

/** The repositories at one end of the name, each with the lines that have it. */
function Ends({
  name: { kind, key, name },
  role,
  filters,
  text,
  version,
}: {
  name: Json<NameOverview>;
  role: Role;
  filters: Filters;
  text?: string;
  version?: string;
}) {
  const query = useApi<Listed<NameEndRow>>("/index/name/ends", {
    kind,
    key,
    role,
    text,
    version,
    skip: filters.skip,
  });
  return (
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
                  {details && <Column className="md:w-1/5">{KINDS[kind].version ?? "How"}</Column>}
                  <Column className="max-md:hidden">In the code</Column>
                </Row>
              </Head>
              <Body>
                {rows.map((row) => (
                  <Row key={`${row.repository.id} ${row.key} ${row.detail}`}>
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
  );
}
