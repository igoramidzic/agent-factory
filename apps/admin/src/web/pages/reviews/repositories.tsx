import type { Listed, Watched, WatchedProject, WatchedScope } from "@af/admin-api";
import { Link } from "react-router";
import { HostIcon, Slug } from "@/components/code";
import { FilterRow, Paged, Pick, SearchBox } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import { NotRunning } from "@/components/review-bits";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { useApi, type Json } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { HOSTS, to } from "@/lib/links";
import { REVIEW_WORDS, type Word } from "@/lib/words";

export function WatchedRepositoriesPage() {
  const query = useApi<Watched>("/reviews/watched", {}, { every: 15_000 });
  return (
    <Page title="Watched repositories">
      <PageHeader
        title="Repositories"
        description="The groups, owners and repositories that are chosen for auto review, and whether it can get at them."
        actions={
          <Button asChild>
            <Link to={to.reviewSettings}>Choose repositories</Link>
          </Button>
        }
      />
      <OfArea area="reviews">
        <Loaded query={query}>
          {({ service, scopes }) => (
            <>
              <NotRunning service={service} />
              {scopes.length > 0 && (
                <>
                  <Scopes scopes={scopes} />
                  <Projects scopes={scopes} />
                </>
              )}
            </>
          )}
        </Loaded>
      </OfArea>
    </Page>
  );
}

/** The numbers are short and their names are long, so these take two lines. */
const COUNT = `${NUMBER} w-24 whitespace-normal`;

function Scopes({ scopes }: { scopes: Json<WatchedScope>[] }) {
  return (
    <Panel>
      <Table>
        <Head>
          <Row>
            <Column>Group or repository</Column>
            <Column>State</Column>
            <Column className={`${COUNT} max-xl:hidden`}>Open requests</Column>
            <Column className={`${COUNT} max-md:hidden`}>Reviewed in 7 days</Column>
            <Column className={`${COUNT} max-lg:hidden`}>Findings in 7 days</Column>
            <Column className={`${COUNT} max-md:hidden`}>Given up</Column>
          </Row>
        </Head>
        <Body>
          {scopes.map((scope) => (
            <Row key={scope.id}>
              <Cell>
                <span className="flex items-start gap-2 font-medium">
                  <HostIcon provider={scope.provider} className="mt-0.5" />
                  <Slug>{scope.name}</Slug>
                </span>
                <span className="block pl-6 text-muted-foreground">
                  added <Ago at={scope.startedAt} />
                </span>
              </Cell>
              <Cell className="max-w-sm">
                <Access scope={scope} />
              </Cell>
              <Cell className={`${NUMBER} max-xl:hidden`}>{formatNumber(scope.open)}</Cell>
              <Cell className={`${NUMBER} max-md:hidden`}>{formatNumber(scope.reviewed)}</Cell>
              <Cell className={`${NUMBER} max-lg:hidden`}>{formatNumber(scope.findings)}</Cell>
              <Cell className={`${NUMBER} max-md:hidden`}>{formatNumber(scope.failed)}</Cell>
            </Row>
          ))}
        </Body>
      </Table>
    </Panel>
  );
}

function Access({ scope }: { scope: Json<WatchedScope> }) {
  const { watched, problem, provider } = scope;
  const [word, text]: [Word, string?] = !watched
    ? [
        { ...REVIEW_WORDS.skipped, label: "No longer watched" },
        "It is no longer chosen. What it reviewed there before stays here.",
      ]
    : problem === "no_access"
      ? [
          { ...REVIEW_WORDS.failed, label: "Refused" },
          provider === "gitlab"
            ? "GitLab refuses its account. Give it the Developer role there."
            : "GitHub refuses its account, or there is no such owner. Look at gh auth status.",
        ]
      : problem === "unreachable"
        ? [
            { ...REVIEW_WORDS.failed, label: "No answer" },
            `${HOSTS[provider]} did not answer the last look. It tries again by itself.`,
          ]
        : [{ ...REVIEW_WORDS.done, label: "Watched" }];
  return (
    <>
      <State word={word} />
      {text && <p className="text-muted-foreground">{text}</p>}
    </>
  );
}

function Projects({ scopes }: { scopes: Json<WatchedScope>[] }) {
  const filters = useFilters();
  const { get, skip } = filters;
  const query = useApi<Listed<WatchedProject>>("/reviews/projects", {
    text: get("q"),
    scope: get("scope"),
    skip,
  });
  return (
    <Section
      title="Activity by repository"
      description="Those in which auto review has met a request."
      actions={
        <FilterRow>
          <SearchBox filters={filters} label="Find a repository" />
          {scopes.length > 1 && (
            <Pick
              filters={filters}
              name="scope"
              label="Watched as part of"
              all="All that it watches"
              options={scopes.map(({ id, name }) => ({ value: id, label: name }))}
            />
          )}
        </FilterRow>
      }
    >
      <Loaded query={query}>
        {({ total, rows }) => (
          <Paged
            filters={filters}
            total={total}
            shown={rows.length}
            none={<Nothing>No repository fits these filters.</Nothing>}
          >
            <Table>
              <Head>
                <Row>
                  <Column>Repository</Column>
                  <Column className={NUMBER}>Open requests</Column>
                  <Column className={`${NUMBER} max-md:hidden`}>Reviewed</Column>
                  <Column className={`${NUMBER} max-md:hidden`}>Findings</Column>
                  <Column className={`${NUMBER} max-lg:hidden`}>Given up</Column>
                  <Column className="pl-8 max-sm:hidden">Last review</Column>
                </Row>
              </Head>
              <Body>
                {rows.map((row) => (
                  <Row key={`${row.provider} ${row.project}`}>
                    <Cell>
                      <span className="flex items-start gap-2 font-medium">
                        <HostIcon provider={row.provider} className="mt-0.5" />
                        <Link
                          to={to.reviews({ project: row.project })}
                          data-row
                          className="underline-offset-4 outline-none after:absolute after:inset-0 hover:underline"
                        >
                          <Slug>{row.project}</Slug>
                        </Link>
                      </span>
                    </Cell>
                    <Cell className={NUMBER}>{formatNumber(row.open)}</Cell>
                    <Cell className={`${NUMBER} max-md:hidden`}>{formatNumber(row.reviewed)}</Cell>
                    <Cell className={`${NUMBER} max-md:hidden`}>{formatNumber(row.findings)}</Cell>
                    <Cell className={`${NUMBER} max-lg:hidden`}>{formatNumber(row.failed)}</Cell>
                    <Cell className="pl-8 text-muted-foreground max-sm:hidden">
                      <Ago at={row.lastAt} />
                    </Cell>
                  </Row>
                ))}
              </Body>
            </Table>
          </Paged>
        )}
      </Loaded>
    </Section>
  );
}
