import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import type { Listed, OwnName, RepositoryDetail, Role } from "@af/admin-api";
import { AgentAnswer } from "@/components/agent-answer";
import {
  Evidence,
  HostIcon,
  HostLink,
  NameLink,
  OutLink,
  Slug,
  TEXT_LINK,
} from "@/components/code";
import { Fact, Facts } from "@/components/facts";
import { Choice, FilterRow, Paged, Pick, SearchBox } from "@/components/filters";
import { LinkTabs } from "@/components/link-tabs";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, PageHeader, Panel } from "@/components/page";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { useApi, type Json } from "@/lib/api";
import { useApp } from "@/lib/app-info";
import { formatNumber, plain, shortSha } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { codeUrl, to, webUrl, type RepositoryTab } from "@/lib/links";
import { KINDS, REPOSITORY_WORDS } from "@/lib/words";

type Detail = Json<RepositoryDetail>;

const ABOVE = { label: "Repositories", to: to.repositories() };

export function RepositoryPage() {
  const { id = "" } = useParams();
  const query = useApi<RepositoryDetail>(`/index/repositories/${id}`, {}, { keep: false });
  return (
    <Page title={query.data?.slug ?? "Repository"}>
      <Loaded query={query} above={ABOVE}>
        {(repository) => <Repository key={repository.id} repository={repository} />}
      </Loaded>
    </Page>
  );
}

function Repository({ repository }: { repository: Detail }) {
  const { get } = useFilters();
  const { id, slug, names } = repository;
  const all = names.reduce((sum, { count }) => sum + count, 0);
  const tabs: { value: RepositoryTab; label: string; count?: number }[] = [
    { value: "names", label: "Names in its code", count: all },
    { value: "answers", label: "What a chat gets" },
  ];
  const tab = tabs.find(({ value }) => value === get("tab"))?.value ?? "names";
  return (
    <>
      <PageHeader
        above={ABOVE}
        title={
          <span className="flex items-start gap-2.5">
            <HostIcon provider={repository.provider} className="mt-1 size-5" />
            <Slug>{slug}</Slug>
          </span>
        }
        description={
          plain(repository.summary || repository.description) || "It has no description."
        }
        actions={<HostLink repository={repository} />}
      />
      <About repository={repository} />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
        <LinkTabs
          label="What the index knows about it"
          value={tab}
          tabs={tabs.map((tab) => ({ ...tab, to: to.repository(id, tab.value) }))}
        />
        {tab === "names" && <Names repository={repository} />}
        {tab === "answers" && (
          <>
            <p className="max-w-3xl text-muted-foreground">
              The exact text that the agent of a chat reads when it asks for this repository. Ask
              something else on the page{" "}
              <Link to={to.answers()} className={TEXT_LINK}>
                What a chat gets
              </Link>
              .
            </p>
            <AgentAnswer question={{ tool: "describe_repository", repository: slug }} />
          </>
        )}
      </div>
    </>
  );
}

function About({ repository }: { repository: Detail }) {
  const { gitlabUrl } = useApp();
  const { state, sha, languages, frameworks, owners, owner, system, lifecycle, topics } =
    repository;
  const [readme, setReadme] = useState(false);
  return (
    <Panel className="grid gap-4 p-4">
      <Facts>
        <Fact label="State">
          <State word={REPOSITORY_WORDS[state]} />
        </Fact>
        <Fact label="Read">
          <Ago at={repository.readAt} />
          {sha && (
            <span className="text-muted-foreground">
              {" "}
              at{" "}
              <OutLink
                href={webUrl(codeUrl(repository, gitlabUrl))}
                title="The commit that all of this is from"
                className="font-mono text-[0.8125rem]"
              >
                {shortSha(sha)}
              </OutLink>
            </span>
          )}
        </Fact>
        <Fact label="Languages">{languages.join(", ") || "None known"}</Fact>
        <Fact label="Files">{formatNumber(repository.files)}</Fact>
        {!!frameworks.length && <Fact label="Built with">{frameworks.join(", ")}</Fact>}
        {(owner ?? owners.length > 0) && (
          <Fact label="Owners">{[owner, ...owners].filter(Boolean).slice(0, 6).join(", ")}</Fact>
        )}
        {system && <Fact label="Part of">{system}</Fact>}
        {lifecycle && <Fact label="Stage of life">{lifecycle}</Fact>}
        {!!topics.length && <Fact label="Topics">{topics.slice(0, 8).join(", ")}</Fact>}
      </Facts>
      {repository.failure && (
        <div className="border-l-2 border-negative pl-3">
          <p>
            {repository.attempts === 1
              ? "The last try to read it failed "
              : `The last ${repository.attempts} tries to read it failed, most recently `}
            <Ago at={repository.attemptedAt} />.
          </p>
          <p className="[overflow-wrap:anywhere] text-muted-foreground">{repository.failure}</p>
        </div>
      )}
      {repository.readme && (
        <div className="grid justify-items-start gap-2">
          <button
            type="button"
            aria-expanded={readme}
            onClick={() => setReadme(!readme)}
            className="flex items-center gap-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
          >
            <ChevronRightIcon
              aria-hidden="true"
              className={readme ? "size-4 rotate-90" : "size-4"}
            />
            The start of its README, as the index has it
          </button>
          {readme && (
            <pre className="max-h-96 w-full overflow-auto bg-muted/50 p-3 font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
              {repository.readme}
            </pre>
          )}
        </div>
      )}
    </Panel>
  );
}

const ROLES: { value: Role; label: string }[] = [
  { value: "uses", label: "It uses" },
  { value: "provides", label: "It provides" },
];

/** Everything that its own code provides and uses. */
function Names({ repository }: { repository: Detail }) {
  const filters = useFilters();
  const counts = (role: Role) =>
    repository.names
      .filter((entry) => entry.role === role)
      .reduce((sum, { count }) => sum + count, 0);
  const role = (filters.get("role") as Role | undefined) ?? "uses";
  const kinds = repository.names.filter((entry) => entry.role === role);
  const query = useApi<Listed<OwnName>>(`/index/repositories/${repository.id}/names`, {
    role,
    kind: filters.get("kind"),
    text: filters.get("q"),
    skip: filters.skip,
  });
  return (
    <>
      <p className="max-w-3xl text-muted-foreground">
        The packages, endpoints, services, topics, tables and images that its own code names, with
        the lines that do. The index does not know which other repositories it works with.
      </p>
      <FilterRow>
        <Choice
          filters={filters}
          name="role"
          label="Which names"
          options={ROLES.map((entry) => ({ ...entry, count: counts(entry.value) }))}
        />
        <SearchBox filters={filters} label="Find a name" />
        <Pick
          filters={filters}
          name="kind"
          label="Kind"
          all="All kinds"
          options={kinds.map(({ kind, count }) => ({
            value: kind,
            label: KINDS[kind].many,
            count,
          }))}
        />
      </FilterRow>
      <Loaded query={query}>
        {({ total, rows }) => (
          <Paged
            filters={filters}
            total={total}
            shown={rows.length}
            none={
              <Nothing>
                {counts(role)
                  ? "No name fits these filters."
                  : role === "uses"
                    ? "The index found nothing that it uses."
                    : "The index found nothing that it provides."}
              </Nothing>
            }
          >
            <Table>
              <Head>
                <Row>
                  <Column>Name</Column>
                  <Column className="max-md:hidden">In the code</Column>
                </Row>
              </Head>
              <Body>
                {rows.map((row) => (
                  <Row key={`${row.kind} ${row.key}`}>
                    <Cell className="min-w-48">
                      <NameLink name={row} detail={row.detail} />
                      <div className="pl-6 md:hidden">
                        <Evidence repository={repository} link={row} />
                      </div>
                    </Cell>
                    <Cell className="max-md:hidden">
                      <Evidence repository={repository} link={row} />
                    </Cell>
                  </Row>
                ))}
              </Body>
            </Table>
          </Paged>
        )}
      </Loaded>
    </>
  );
}
