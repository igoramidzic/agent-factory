import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";
import type { Listed } from "../../../server/http";
import type { Role, Side } from "../../../server/codebase-index/browser";
import type { OwnNameRow } from "../../../server/codebase-index/names";
import type {
  LinkedRow,
  ReachedRow,
  RepositoryDetail,
} from "../../../server/codebase-index/repositories";
import { AgentAnswer } from "@/components/agent-answer";
import {
  EndOf,
  Evidence,
  HostIcon,
  HostLink,
  NameLink,
  OutLink,
  PlaceLink,
  RepositoryLink,
  Slug,
} from "@/components/code";
import { Fact, Facts } from "@/components/facts";
import { Choice, FilterRow, Paged, Pick, SearchBox } from "@/components/filters";
import { LinkTabs } from "@/components/link-tabs";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, PageHeader, Panel } from "@/components/page";
import { State } from "@/components/state";
import { Surroundings } from "@/components/surroundings";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { useApi, type Json } from "@/lib/api";
import { useApp } from "@/lib/app-info";
import { count, formatNumber, plain, shortSha } from "@/lib/format";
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
  const { id, slug, usedBy, uses, names } = repository;
  const all = names.reduce((sum, { count }) => sum + count, 0);
  const tabs: { value: RepositoryTab; label: string; count?: number }[] = [
    { value: "usedBy", label: "Used by", count: usedBy },
    { value: "uses", label: "Uses", count: uses },
    { value: "names", label: "All its names", count: all },
    { value: "reach", label: "What a change can reach" },
    { value: "answers", label: "What a chat gets" },
  ];
  const tab =
    tabs.find(({ value }) => value === get("tab"))?.value ?? (usedBy || !uses ? "usedBy" : "uses");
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
      <Surroundings repository={repository} />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
        <LinkTabs
          label="What the index knows about it"
          value={tab}
          tabs={tabs.map((tab) => ({ ...tab, to: to.repository(id, tab.value) }))}
        />
        {(tab === "usedBy" || tab === "uses") && (
          <Linked key={tab} repository={repository} side={tab} />
        )}
        {tab === "names" && <Names repository={repository} />}
        {tab === "reach" && <Reach repository={repository} />}
        {tab === "answers" && (
          <AgentAnswer
            question={{ tool: "describe_repository", repository: slug }}
            others={[{ tool: "find_dependents", repository: slug }]}
          />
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

/** The repositories on one side, each with the names that tie the two. */
function Linked({ repository, side }: { repository: Detail; side: Side }) {
  const filters = useFilters();
  const size = 25;
  const query = useApi<Listed<LinkedRow>>(`/index/repositories/${repository.id}/linked`, {
    side,
    text: filters.get("q"),
    skip: (filters.page - 1) * size,
  });
  const none = !repository[side];
  return (
    <>
      <p className="max-w-3xl text-muted-foreground">
        {side === "usedBy"
          ? "These use something that this repository provides. Beside each name is the line of code that says so."
          : "This repository uses something that these provide. Beside each name is the line of code that says so."}
      </p>
      {!none && (
        <FilterRow>
          <SearchBox filters={filters} label="Find a repository" />
        </FilterRow>
      )}
      <Loaded query={query}>
        {({ total, rows }) => (
          <Paged
            filters={filters}
            total={total}
            size={size}
            shown={rows.length}
            none={
              <Nothing>
                {!none
                  ? "None of them has this in its name."
                  : side === "usedBy"
                    ? "No other repository of the index uses it, as far as the code shows."
                    : "It uses none of the other repositories of the index, as far as the code shows."}
              </Nothing>
            }
          >
            <ul className="divide-y">
              {rows.map((row) => (
                <LinkedRepository
                  key={row.repository.id}
                  row={row}
                  repository={repository}
                  side={side}
                />
              ))}
            </ul>
          </Paged>
        )}
      </Loaded>
    </>
  );
}

function LinkedRepository({
  row,
  repository,
  side,
}: {
  row: Json<LinkedRow>;
  repository: Detail;
  side: Side;
}) {
  const [all, setAll] = useState(false);
  const { data } = useApi<Listed<LinkedRow>>(
    `/index/repositories/${repository.id}/linked`,
    { side, other: row.repository.id },
    { enabled: all },
  );
  const names = (all && data?.rows[0]?.names) || row.names;
  const [user, provider] =
    side === "usedBy" ? [row.repository, repository] : [repository, row.repository];
  return (
    <li className="grid gap-2 px-4 py-3">
      <div className="flex items-start justify-between gap-4">
        <RepositoryLink repository={row.repository} />
        <span className="shrink-0 text-muted-foreground">{count(row.count, "name")}</span>
      </div>
      <ul className="grid gap-2 pl-6 md:gap-1.5">
        {names.map(({ used, provided }) => (
          <li
            key={`${used.kind} ${used.key} ${provided.key}`}
            className="grid gap-x-6 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
          >
            <NameLink name={provided} detail={used.detail} />
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] content-start gap-x-3 pl-6 md:pl-0">
              <dt className="text-muted-foreground">used in</dt>
              <dd>
                <Evidence repository={user} link={used} />
              </dd>
              <dt className="text-muted-foreground">provided in</dt>
              <dd>
                <Evidence repository={provider} link={provided} />
              </dd>
            </dl>
          </li>
        ))}
      </ul>
      {row.count > names.length && (
        <Button
          variant="link"
          size="xs"
          className="ml-6 w-fit px-0"
          disabled={all}
          onClick={() => setAll(true)}
        >
          {all ? "Loading…" : `Show all ${formatNumber(row.count)} names`}
        </Button>
      )}
    </li>
  );
}

const ROLES: { value: Role; label: string }[] = [
  { value: "uses", label: "It uses" },
  { value: "provides", label: "It provides" },
];

/** Everything that it provides and uses, also what no other repository has. */
function Names({ repository }: { repository: Detail }) {
  const filters = useFilters();
  const counts = (role: Role) =>
    repository.names
      .filter((entry) => entry.role === role)
      .reduce((sum, { count }) => sum + count, 0);
  const role = (filters.get("role") as Role | undefined) ?? "uses";
  const kinds = repository.names.filter((entry) => entry.role === role);
  const query = useApi<Listed<OwnNameRow>>(`/index/repositories/${repository.id}/names`, {
    role,
    kind: filters.get("kind"),
    text: filters.get("q"),
    skip: filters.skip,
  });
  return (
    <>
      <p className="max-w-3xl text-muted-foreground">
        Everything that ties it to others, also where the index does not have the other end, such as
        a package from the internet.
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
                  <Column>{role === "uses" ? "Provided by" : "Used by"}</Column>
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
                    <Cell>
                      <EndOf
                        end={row.others}
                        none={role === "uses" ? "Nobody in the index" : "Nobody"}
                      />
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

const STEPS = 100;

/** All that may notice a change, step by step. */
function Reach({ repository }: { repository: Detail }) {
  const query = useApi<ReachedRow[]>(`/index/repositories/${repository.id}/reach`);
  return (
    <>
      <p className="max-w-3xl text-muted-foreground">
        Repositories that may notice when this one changes. First those that use it, and then those
        that build in what these publish, step by step. It is what the code says, and not a proof:
        most changes reach far fewer.
      </p>
      <Loaded query={query}>
        {(rows) => {
          if (!rows.length)
            return (
              <Panel>
                <Nothing>
                  Nothing in the index uses it, so a change stays here as far as the code shows.
                </Nothing>
              </Panel>
            );
          // They come in the order of their steps.
          const steps = [...new Set(rows.map(({ step }) => step))];
          return steps.map((step) => (
            <Step key={step} step={step} rows={rows.filter((row) => row.step === step)} />
          ));
        }}
      </Loaded>
    </>
  );
}

function Step({ step, rows }: { step: number; rows: Json<ReachedRow>[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, STEPS);
  return (
    <section className="grid gap-2">
      <h3 className="font-medium">
        {step === 1 ? "Uses it directly" : step === 2 ? "Builds in one of those" : `Step ${step}`}{" "}
        <span className="font-normal text-muted-foreground tabular-nums">
          {formatNumber(rows.length)}
        </span>
      </h3>
      <Panel>
        <Table>
          <Head>
            <Row>
              <Column className={step > 1 ? "lg:w-1/4" : "lg:w-[32%]"}>Repository</Column>
              <Column className={step > 1 ? "lg:w-1/4" : "lg:w-[31%]"}>By</Column>
              <Column className="max-md:hidden">In the code</Column>
              {step > 1 && <Column className="max-lg:hidden">Which comes from</Column>}
            </Row>
          </Head>
          <Body>
            {shown.map((row) => (
              <Row key={row.repository.id}>
                <Cell className="min-w-44">
                  <RepositoryLink repository={row.repository} tab="reach" />
                </Cell>
                <Cell className="min-w-44">
                  <NameLink name={row} detail={row.detail} />
                </Cell>
                <Cell className="max-md:hidden">
                  {row.place && <PlaceLink repository={row.repository} place={row.place} />}
                </Cell>
                {step > 1 && (
                  <Cell className="max-lg:hidden">
                    {row.through && (
                      <RepositoryLink repository={row.through} className="font-normal" />
                    )}
                  </Cell>
                )}
              </Row>
            ))}
          </Body>
        </Table>
        {rows.length > shown.length && (
          <div className="border-t px-4 py-2">
            <Button variant="link" className="px-0" onClick={() => setAll(true)}>
              Show all {formatNumber(rows.length)}
            </Button>
          </div>
        )}
      </Panel>
    </section>
  );
}
