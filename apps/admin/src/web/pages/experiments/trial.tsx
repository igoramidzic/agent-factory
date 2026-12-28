import { CircleCheckIcon, CircleDashedIcon } from "lucide-react";
import { Link, useParams } from "react-router";
import type { TrialDetail } from "@af/admin-api";
import { ContenderName, Promised, ShareOf } from "@/components/experiment-bits";
import { Fact, Facts } from "@/components/facts";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import { Prose } from "@/components/prose";
import { SeverityMark } from "@/components/review-bits";
import { State } from "@/components/state";
import { Ago, Until } from "@/components/time";
import { Button } from "@/components/ui/button";
import { Written } from "@/components/written";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { shortName } from "@/lib/experiments";
import { count, formatDuration, formatNumber, formatShare } from "@/lib/format";
import { to } from "@/lib/links";
import { OMITTED, reasonWords, trialWord } from "@/lib/words";
import { GradedFindingCard } from "./finding";
import { ABOVE } from "./frame";

type Detail = Json<TrialDetail>;

export function TrialPage() {
  const { id = "" } = useParams();
  const query = useApi<TrialDetail>(
    `/experiments/trials/${id}`,
    {},
    {
      every: (last) =>
        last && (last.status === "waiting" || last.status === "running") ? LIVE_MS : false,
      keep: false,
    },
  );
  return (
    <Page title={query.data?.title ?? "A review of an experiment"}>
      <Loaded query={query} above={ABOVE}>
        {(trial) => <Trial trial={trial} />}
      </Loaded>
    </Page>
  );
}

function Trial({ trial }: { trial: Detail }) {
  const { experiment, experimentName, title, caseId, status, reason, repeat, kind, judgeModel } =
    trial;
  const { planted, found, verdicts, findings, tokens, judgeTokens, seconds, shown, finishedAt } =
    trial;
  const { overview, refuted, omitted, read, served, dueAt, attempts, changed } = trial;
  const over = status === "done" || status === "failed";
  const others = served.filter((name) => !name.startsWith(shortName(trial.model).split("@")[0]!));
  return (
    <>
      <PageHeader
        above={{ label: experimentName || "Its experiment", to: to.experiment(experiment) }}
        title={title}
        description={
          <>
            {kind === "judges" ? "Graded by " : "Reviewed by "}
            <ContenderName contender={trial} />
            {repeat > 1 && `, try ${repeat}`}
          </>
        }
        actions={
          !changed && (
            <Button variant="outline" asChild>
              <Link to={to.test(caseId)}>Look at the change</Link>
            </Button>
          )
        }
      />
      <Panel className="grid gap-4 p-4">
        <Facts>
          <Fact label="State">
            <State word={trialWord(trial)} />
            {status === "waiting" && attempts > 0 && (
              <span className="block text-muted-foreground">
                Tries again <Until at={dueAt} />
              </span>
            )}
          </Fact>
          {over && finishedAt && (
            <Fact label="Finished">
              <Ago at={finishedAt} />
            </Fact>
          )}
          {status === "done" && kind === "reviews" && (
            <>
              <Fact label="Planted bugs found">
                {planted.length ? (
                  <ShareOf share={{ count: found.length, of: planted.length }} />
                ) : (
                  "There are none"
                )}
              </Fact>
              <Fact label="False alarms">{formatNumber(verdicts.false)}</Fact>
            </>
          )}
          {seconds !== null && <Fact label="Time">{formatDuration(seconds * 1000)}</Fact>}
          {tokens.input > 0 && (
            <Fact label="Tokens">
              {formatNumber(tokens.input + tokens.output)}
              <span className="block text-muted-foreground">
                {formatNumber(tokens.input)} read, {formatNumber(tokens.cached)} of them from the
                cache, and {formatNumber(tokens.output)} written
              </span>
            </Fact>
          )}
          {judgeModel && judgeTokens.input > 0 && (
            <Fact label="Judge">
              <span className="font-mono text-[0.8125rem] [overflow-wrap:anywhere]">
                {shortName(judgeModel)}
              </span>
              <span className="block text-muted-foreground">
                {formatNumber(judgeTokens.input + judgeTokens.output)} tokens
              </span>
            </Fact>
          )}
          {shown !== null && shown < 1 && (
            <Fact label="Given to it">
              {formatShare(shown, 1)} of the change
              <span className="block text-muted-foreground">The rest was too much to read.</span>
            </Fact>
          )}
        </Facts>
        {reason && (
          <div className="border-l-2 pl-3">
            <p>
              {reasonWords(reason).label}
              {status === "waiting" && " on the last try"}.
            </p>
            <p className="text-muted-foreground">
              {reasonWords(reason).text}
              {status === "done" && " It counts as if it had found nothing."}
            </p>
          </div>
        )}
        {others.length > 0 && (
          <p className="text-warning">
            {others.join(" and ")} answered in place of this model for a part of the review.
          </p>
        )}
        {changed && (
          <p className="text-muted-foreground">
            The pull request was changed since, so this review no longer counts in the comparison of
            the models.
          </p>
        )}
      </Panel>
      {kind === "reviews" && status === "done" && planted.length > 0 && (
        <Section title="What it should have found">
          <Panel>
            <ul className="divide-y">
              {planted.map((bug) => (
                <Planted key={bug.id} bug={bug} trial={trial} />
              ))}
            </ul>
          </Panel>
        </Section>
      )}
      {status === "done" && !reason && (
        <Section
          title={
            kind === "judges"
              ? "What it graded"
              : findings.length
                ? "What it said"
                : "It said nothing"
          }
          description={
            kind === "judges"
              ? undefined
              : refuted
                ? `It dropped ${count(refuted, "other finding")} itself, after a second look.`
                : undefined
          }
        >
          {findings.length > 0 ? (
            <Panel>
              <ul className="divide-y">
                {findings.map((finding) => (
                  <GradedFindingCard key={finding.id} finding={finding} planted={planted} />
                ))}
              </ul>
            </Panel>
          ) : (
            <Panel>
              <Nothing>
                {planted.length
                  ? "It read the change and reported nothing."
                  : "It read the change and reported nothing, which is right: there is no bug in it."}
              </Nothing>
            </Panel>
          )}
        </Section>
      )}
      {overview && (
        <Section title="Its overview" description="What it would have written on the request.">
          <Panel className="p-4">
            <p className="max-w-3xl leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
              <Prose>{overview}</Prose>
            </p>
          </Panel>
        </Section>
      )}
      {read.length > 0 && (
        <Section title="What else it read" description="Files that it opened besides the change.">
          <Panel>
            <ul className="columns-1 gap-8 px-4 py-3 md:columns-2">
              {read.map((path) => (
                <li key={path} className="py-0.5">
                  <Written>{path}</Written>
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}
      {omitted.length > 0 && (
        <Section title="What it did not read">
          <Panel>
            <ul className="max-h-96 divide-y overflow-y-auto">
              {omitted.map(({ path, why }) => (
                <li
                  key={path}
                  className="flex flex-wrap justify-between gap-x-6 gap-y-0.5 px-4 py-2"
                >
                  <Written>{path}</Written>
                  <span className="text-muted-foreground">{OMITTED[why]}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}
    </>
  );
}

function Planted({ bug, trial }: { bug: Detail["planted"][number]; trial: Detail }) {
  const by = trial.findings.find(
    ({ verdict, bugs }) => verdict === "found" && bugs.includes(bug.id),
  );
  return (
    <li className="grid gap-1.5 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <State
          word={
            by
              ? { label: "Found", icon: CircleCheckIcon, tone: "good" }
              : { label: "Missed", icon: CircleDashedIcon, tone: "bad" }
          }
        />
        <SeverityMark severity={bug.severity} />
      </div>
      <h3 className="font-medium [overflow-wrap:anywhere]">
        {by ? (
          // The page has a base address, which a link to a part of it would lead to.
          <button
            type="button"
            title="Show what it said"
            onClick={() => document.getElementById(`finding-${by.id}`)?.scrollIntoView()}
            className="cursor-pointer text-left underline-offset-4 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Prose>{bug.title}</Prose>
          </button>
        ) : (
          <Prose>{bug.title}</Prose>
        )}
      </h3>
      {!by && bug.problem && (
        <p className="max-w-3xl leading-relaxed text-muted-foreground">
          <Prose>{bug.problem}</Prose>
        </p>
      )}
      {!by && bug.promise && <Promised>{bug.promise}</Promised>}
    </li>
  );
}
