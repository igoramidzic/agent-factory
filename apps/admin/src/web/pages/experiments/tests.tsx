import { Link } from "react-router";
import type { TestCase } from "@af/admin-api";
import { formatRate, ShareOf } from "@/components/experiment-bits";
import { Choice, FilterRow, Pick } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Panel, Section } from "@/components/page";
import { SeverityMark } from "@/components/review-bits";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { useApi, type Json } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { count, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { Frame } from "./frame";

type Test = Json<TestCase>;

const ORDERS = [
  { value: "codebase", label: "By codebase" },
  { value: "hardest", label: "Hardest first" },
];

/** All looks at all of its bugs. */
const foundOf = ({ bugs }: Test) =>
  bugs.reduce((sum, { found }) => ({ count: sum.count + found.count, of: sum.of + found.of }), {
    count: 0,
    of: 0,
  });

/** Those that models do worst on come first, and those that nobody tried come last. */
function hardness(test: Test): number {
  const found = foundOf(test);
  if (!test.reviews) return Infinity;
  return found.of ? found.count / found.of : 2 - test.falseAlarms / test.reviews;
}

export function TestsPage() {
  const filters = useFilters();
  const query = useApi<TestCase[]>("/experiments/cases");
  const codebase = filters.get("codebase");
  const hardest = filters.get("order") === "hardest";
  return (
    <Frame tab="tests" title="Test pull requests">
      <Loaded query={query}>
        {(tests) => {
          const groups = new Map<string, Test[]>();
          for (const test of tests)
            groups.set(test.codebase.id, [...(groups.get(test.codebase.id) ?? []), test]);
          const chosen = tests.filter((test) => !codebase || test.codebase.id === codebase);
          return (
            <>
              <p className="max-w-3xl leading-relaxed text-muted-foreground">
                {count(tests.length, "pull request")} in small codebases that were written for this,
                so that no model can know them. Their bugs were planted and tried out. Some have
                none, but look as if they had one.
              </p>
              <FilterRow>
                <Choice filters={filters} name="order" label="Order" options={ORDERS} />
                <Pick
                  filters={filters}
                  name="codebase"
                  label="Codebase"
                  all="All codebases"
                  options={[...groups.values()].map(([test]) => ({
                    value: test!.codebase.id,
                    label: test!.codebase.name,
                  }))}
                />
              </FilterRow>
              {hardest ? (
                <Tests tests={chosen.toSorted((a, b) => hardness(a) - hardness(b))} named />
              ) : (
                [...groups.values()]
                  .filter(([test]) => !codebase || test!.codebase.id === codebase)
                  .map((mine) => (
                    <Section
                      key={mine[0]!.codebase.id}
                      title={mine[0]!.codebase.name}
                      description={`${mine[0]!.codebase.language}. ${mine[0]!.codebase.about}.`}
                    >
                      <Tests tests={mine} />
                    </Section>
                  ))
              )}
            </>
          );
        }}
      </Loaded>
    </Frame>
  );
}

/** The columns have a width of their own, so that those of all codebases are under each other. */
function Tests({ tests, named = false }: { tests: Test[]; named?: boolean }) {
  return (
    <Panel>
      <Table>
        <Head>
          <Row>
            <Column>Pull request</Column>
            <Column className={cn(NUMBER, "w-20 max-md:hidden")}>Lines</Column>
            <Column className="w-36 max-sm:hidden">Bugs</Column>
            <Column className="w-36">Found</Column>
            <Column className={cn(NUMBER, "w-28 max-lg:hidden")}>False alarms</Column>
            <Column className={cn(NUMBER, "w-24 max-lg:hidden")}>Reviews</Column>
          </Row>
        </Head>
        <Body>
          {tests.map((test) => {
            const { id, title, lines, bugs, reviews, falseAlarms, codebase } = test;
            const never = bugs.filter(({ found }) => found.of && !found.count).length;
            return (
              <Row key={id}>
                <Cell className="min-w-44">
                  <Link
                    to={to.test(id)}
                    data-row
                    className="font-medium [overflow-wrap:anywhere] underline-offset-4 outline-none after:absolute after:inset-0 hover:underline"
                  >
                    {title}
                  </Link>
                  {named && <p className="text-muted-foreground">{codebase.name}</p>}
                </Cell>
                <Cell className={cn(NUMBER, "max-md:hidden")}>
                  {formatNumber(lines.added + lines.removed)}
                </Cell>
                <Cell className="max-sm:hidden">
                  {bugs.length ? (
                    <span className="flex flex-wrap gap-x-3">
                      {(["high", "medium", "low"] as const).map((severity) => {
                        const mine = bugs.filter((bug) => bug.severity === severity).length;
                        return (
                          mine > 0 && (
                            <SeverityMark key={severity} severity={severity}>
                              {mine}
                              <span className="sr-only"> of {severity} severity</span>
                            </SeverityMark>
                          )
                        );
                      })}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">None</span>
                  )}
                </Cell>
                <Cell>
                  {bugs.length > 0 && reviews > 0 && <ShareOf share={foundOf(test)} />}
                  {never > 0 && (
                    <p className="text-warning">
                      {never === bugs.length ? "Never found" : `${never} never found`}
                    </p>
                  )}
                  {!reviews && <span className="text-muted-foreground">Not tried yet</span>}
                </Cell>
                <Cell className={cn(NUMBER, "max-lg:hidden")}>
                  {reviews ? formatRate(falseAlarms / reviews) : "–"}
                </Cell>
                <Cell className={cn(NUMBER, "max-lg:hidden")}>{formatNumber(reviews)}</Cell>
              </Row>
            );
          })}
        </Body>
      </Table>
    </Panel>
  );
}
