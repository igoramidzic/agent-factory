import { Fragment } from "react";
import { Link, useSearchParams } from "react-router";
import type { TestCaseDetail } from "@af/admin-api";
import { LINK } from "@/components/code";
import { ContenderName, formatRate, Promised, shadeOf } from "@/components/experiment-bits";
import { Loaded } from "@/components/loaded";
import { Page, PageHeader, Panel, Section } from "@/components/page";
import { Prose } from "@/components/prose";
import { SeverityMark } from "@/components/review-bits";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Written } from "@/components/written";
import { useApi, type Json } from "@/lib/api";
import { contenderKey, shortName } from "@/lib/experiments";
import { count, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { cn } from "@/lib/utils";
import { BUG_GROUPS, VERDICT_WORDS } from "@/lib/words";
import { Change } from "./change";

type Detail = Json<TestCaseDetail>;

const ABOVE = { label: "Test pull requests", to: to.tests() };
const TEXT = "max-w-3xl leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]";

export function TestPage() {
  const [params] = useSearchParams();
  const id = params.get("id") ?? "";
  const query = useApi<TestCaseDetail>("/experiments/case", { id }, { keep: false });
  return (
    <Page title={query.data?.title ?? "A test pull request"}>
      <Loaded query={query} above={ABOVE}>
        {(test) => <Test test={test} />}
      </Loaded>
    </Page>
  );
}

function Test({ test }: { test: Detail }) {
  const { title, codebase, lines, files, request, planted, known, models, others, changed } = test;
  return (
    <>
      <PageHeader
        above={ABOVE}
        title={title}
        description={`${codebase.name}, ${codebase.language}. ${formatNumber(lines.added)} lines added and ${formatNumber(lines.removed)} removed in ${count(files, "file")}.`}
      />
      <Section
        title={planted.length ? count(planted.length, "planted bug") : "No bug was planted"}
        description={
          planted.length ? undefined : "Whatever a model reports here is most likely a false alarm."
        }
      >
        {planted.length > 0 && (
          <Panel>
            <ol className="divide-y">
              {planted.map((bug, index) => (
                <li key={bug.id} className="grid gap-1.5 px-4 py-4">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="bg-foreground px-1.5 text-background">Bug {index + 1}</span>
                    <SeverityMark severity={bug.severity} />
                    <span className="text-muted-foreground">
                      {BUG_GROUPS.kind.names[bug.kind]}. To be seen{" "}
                      {BUG_GROUPS.reach.names[bug.reach].toLowerCase()}.
                    </span>
                    <Found share={test.bugs[index]!.found} />
                  </div>
                  <h3 className="font-medium [overflow-wrap:anywhere]">
                    <Prose>{bug.title}</Prose>
                  </h3>
                  <p className={TEXT}>
                    <Prose>{bug.problem}</Prose>
                  </p>
                  {bug.promise && <Promised>{bug.promise}</Promised>}
                </li>
              ))}
            </ol>
          </Panel>
        )}
      </Section>
      {models.length > 0 && (
        <Section title="Who found what">
          <Panel>
            <Table>
              <Head>
                <Row>
                  <Column>Model</Column>
                  {planted.map(({ id }, index) => (
                    <Column key={id} className="text-center">
                      Bug {index + 1}
                    </Column>
                  ))}
                  <Column className={NUMBER}>False alarms</Column>
                  <Column className={NUMBER}>Reviews</Column>
                </Row>
              </Head>
              <Body>
                {models.map((model) => (
                  <Row key={contenderKey(model)}>
                    <Cell>
                      <ContenderName contender={model} />
                    </Cell>
                    {model.found.map((share, index) => (
                      <Cell key={planted[index]!.id} className="p-0.5 align-middle">
                        <span
                          className={cn(
                            "grid min-w-14 place-content-center py-2 tabular-nums",
                            shadeOf(share),
                          )}
                        >
                          {share.count}/{share.of}
                        </span>
                      </Cell>
                    ))}
                    <Cell className={NUMBER}>{formatRate(model.falseAlarms / model.reviews)}</Cell>
                    <Cell className={NUMBER}>{formatNumber(model.reviews)}</Cell>
                  </Row>
                ))}
              </Body>
            </Table>
          </Panel>
        </Section>
      )}
      <Section title="The request" description={`By ${request.author}, from ${request.branch}.`}>
        <Panel className="p-4">
          <p className={TEXT}>
            <Words
              text={request.description.trim() || "It has no description."}
              planted={planted}
            />
          </p>
        </Panel>
      </Section>
      <Section title="The change">
        <Change changed={changed} planted={planted} />
      </Section>
      {known.length > 0 && (
        <Section
          title="What else may be said about it"
          description="Looked up beforehand. The judge knows these as well."
        >
          <Panel>
            <ul className="divide-y">
              {known.map(({ verdict, claim, because }) => (
                <li key={claim} className="grid gap-1 px-4 py-3">
                  <State word={VERDICT_WORDS[verdict === "real" ? "real" : "false"]} />
                  <p className="max-w-3xl font-medium [overflow-wrap:anywhere]">
                    <Prose>{claim}</Prose>
                  </p>
                  <p className={cn(TEXT, "text-muted-foreground")}>
                    <Prose>{because}</Prose>
                  </p>
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}
      {others.length > 0 && (
        <Section
          title="What models said besides"
          description="If one of these is right, it is a bug that nobody planted. It should be fixed in the test, or be known to the judge."
        >
          <Panel>
            <ul className="divide-y">
              {others.map((finding) => (
                <li key={finding.id} className="grid gap-1 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <State word={VERDICT_WORDS[finding.verdict]} />
                    <span className="font-mono text-[0.8125rem] text-muted-foreground">
                      {shortName(finding.model)}
                    </span>
                  </div>
                  <Link
                    to={to.trial(finding.trial)}
                    className={cn(LINK, "w-fit max-w-3xl font-medium [overflow-wrap:anywhere]")}
                  >
                    <Prose>{finding.title}</Prose>
                  </Link>
                  <p className="text-muted-foreground">
                    <Written>{`${finding.path}:${finding.line}`}</Written>
                  </p>
                  {finding.because && (
                    <p className={cn(TEXT, "text-muted-foreground")}>
                      <Prose>{finding.because}</Prose>
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}
    </>
  );
}

/** What the author wrote, with a mark on what the change does not keep. */
function Words({ text, planted }: { text: string; planted: Detail["planted"] }) {
  const promises: { from: number; to: number; bugs: number[] }[] = [];
  const found = planted.flatMap(({ promise }, index) => {
    const from = promise ? text.indexOf(promise) : -1;
    return from < 0 ? [] : [{ from, to: from + promise!.length, bug: index + 1 }];
  });
  for (const { from, to, bug } of found.toSorted((a, b) => a.from - b.from)) {
    const last = promises.at(-1);
    // Two bugs can break the same words.
    if (!last || from >= last.to) promises.push({ from, to, bugs: [bug] });
    else {
      last.to = Math.max(last.to, to);
      last.bugs = [...last.bugs, bug].toSorted((a, b) => a - b);
    }
  }
  return (
    <>
      {promises.map(({ from, to, bugs }, index) => (
        <Fragment key={from}>
          <Prose>{text.slice(promises[index - 1]?.to ?? 0, from)}</Prose>
          <mark className="bg-transparent text-inherit underline decoration-2 underline-offset-4">
            <Prose>{text.slice(from, to)}</Prose>
          </mark>
          {bugs.map((bug) => (
            <Fragment key={bug}>
              {" "}
              <span className="bg-foreground px-1.5 whitespace-nowrap text-background">
                Bug {bug}
              </span>
            </Fragment>
          ))}
        </Fragment>
      ))}
      <Prose>{text.slice(promises.at(-1)?.to ?? 0)}</Prose>
    </>
  );
}

/** How often a bug was found. One that nobody finds may be too hard, or not a bug. */
function Found({ share }: { share: Detail["bugs"][number]["found"] }) {
  if (!share.of) return null;
  return share.count ? (
    <span className="text-muted-foreground">
      Found in {formatNumber(share.count)} of {count(share.of, "review")}
    </span>
  ) : (
    <span className="text-warning">No model has found this yet</span>
  );
}
