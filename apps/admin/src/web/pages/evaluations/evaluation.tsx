import { ColumnsIcon, FileTextIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useParams } from "react-router";
import type { EvaluationDetail, ModelResult } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import {
  InstructionsLink,
  KindLabel,
  Progress,
  RunnerNotice,
  ScorePanel,
} from "@/components/evaluation-bits";
import { Cost } from "@/components/cost";
import { Fact, Facts } from "@/components/facts";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, Intro, Panel, Section, Actions } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { State } from "@/components/state";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { countsOf, sizeOf, titleOf, tokensOf } from "@/lib/evaluations";
import { count, formatDuration, formatNumber, formatShare, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { evaluationWord } from "@/lib/words";
import { Continue, EvaluationActions } from "./actions";
import { ByGroup } from "./by-group";
import { ChangeSize } from "./change-size";
import { FoundBy } from "./found-by";
import { JudgeNumbers, MistakeKinds } from "./judges";
import { Matrix } from "./matrix";

type Detail = Json<EvaluationDetail>;

export function EvaluationPage() {
  const { id = "" } = useParams();
  const query = useApi<EvaluationDetail>(
    `/evaluations/${id}`,
    {},
    { every: (last) => (last?.state === "running" ? LIVE_MS : 6 * LIVE_MS), keep: false },
  );
  return (
    <Page
      title={query.data ? titleOf(query.data) : "An evaluation"}
      mark={query.data && <KindLabel kind={query.data.kind} />}
    >
      <Loaded query={query} single>
        {(evaluation) => <Evaluation evaluation={evaluation} />}
      </Loaded>
    </Page>
  );
}

function Evaluation({ evaluation }: { evaluation: Detail }) {
  const { kind, judge, startedBy, createdAt, state, trials, used, judgeTokens } = evaluation;
  const { result, cases, cells, judged, misjudged, instructions } = evaluation;
  const repeats = Math.max(1, ...cells.map(({ repeat }) => repeat));
  const byJudge = judgeTokens.input + judgeTokens.output;
  const sizes = cases.filter(({ size }) => size !== null);
  const usual = cases.filter(({ size }) => size === null);
  const of = (tests: typeof cases) => {
    const ids = new Set(tests.map(({ id }) => id));
    return cells.filter(({ caseId }) => ids.has(caseId));
  };
  return (
    <>
      <Intro>
        {sizeOf({ ...evaluation, cases: cases.length, repeats })}. Started <Ago at={createdAt} />
        {startedBy && ` by ${startedBy}`}
      </Intro>
      <Actions>
        {kind === "reviews" && trials.done > 0 && (
          <>
            <Button asChild>
              <Link to={to.report({ of: evaluation.id })}>
                <FileTextIcon />
                Report
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to={to.compare({ of: evaluation.id })}>
                <ColumnsIcon />
                Compare
              </Link>
            </Button>
          </>
        )}
        <EvaluationActions evaluation={evaluation} />
      </Actions>
      {state !== "finished" && <RunnerNotice />}
      {(state !== "finished" || trials.failed > 0) && <Status evaluation={evaluation} />}
      {kind === "judges" ? (
        <>
          {judged && trials.done > 0 && (
            <>
              <JudgeNumbers judged={judged} cost={<RunCost evaluation={evaluation} />} />
              <MistakeKinds id={evaluation.id} misjudged={misjudged} />
            </>
          )}
          {cases.length > 0 && (
            <Matrix
              title="Every pull request"
              description="How many findings on each it graded right. Choose one to see them."
              cases={cases}
              cells={cells}
              judging
            />
          )}
        </>
      ) : result && trials.done ? (
        <>
          {result.score && <ScorePanel score={result.score} />}
          {result.reviews > 0 && (
            <Numbers result={result} cost={<RunCost evaluation={evaluation} />} />
          )}
          <ByGroup result={result} />
          {result.bugs.of > 0 && <FoundBy results={[result]} />}
          <ChangeSize results={[result]} />
        </>
      ) : (
        <Panel>
          <Nothing>
            {state === "running"
              ? "The first results come in a minute or two."
              : "No review of it has ended yet."}
          </Nothing>
        </Panel>
      )}
      {kind === "reviews" && usual.length > 0 && (
        <Matrix
          title="Every review"
          description="Choose one to see what the model said, and to correct a grade."
          cases={usual}
          cells={of(usual)}
        />
      )}
      {kind === "reviews" && sizes.length > 0 && (
        <Matrix
          title="The same bugs in ever larger changes"
          description="These do not count in the score."
          cases={sizes}
          cells={of(sizes)}
        />
      )}
      <Section title="How it ran">
        <Panel className="p-4">
          <Facts>
            {kind === "reviews" && (
              <Fact label="Instructions of the reviewer">
                <Versions versions={instructions.reviewer} />
              </Fact>
            )}
            <Fact label="Instructions of the judge">
              <Versions versions={instructions.judge} />
            </Fact>
            {judge && <Fact label="Judge">{modelName(judge)}</Fact>}
            <Fact label="Tokens">
              {formatShort(used)}
              {byJudge > 0 && `, ${formatShort(byJudge)} for the judge`}
            </Fact>
          </Facts>
        </Panel>
        {kind === "reviews" && instructions.reviewer.length > 1 && (
          <p className="max-w-3xl text-muted-foreground">
            The instructions changed while this ran, so its reviews cannot be compared to the point.
          </p>
        )}
        {evaluation.model === judge && (
          <p className="max-w-3xl text-muted-foreground">
            The judge is also the reviewer, so it graded its own findings. That can favour it.
          </p>
        )}
      </Section>
    </>
  );
}

/** What all of it cost so far, the reviews that do not count in the score included. */
function RunCost({ evaluation }: { evaluation: Detail }) {
  const { kind, model, judge, used, modelTokens, judgeTokens } = evaluation;
  const kept = [modelTokens, judgeTokens].reduce((sum, one) => sum + one.input + one.output, 0);
  return (
    <Cost
      kind={kind}
      model={model}
      judge={judge}
      tokens={modelTokens}
      judgeTokens={judgeTokens}
      lost={used - kept}
    />
  );
}

/** What its score is made of, and what it took. */
function Numbers({ result, cost }: { result: Json<ModelResult>; cost: ReactNode }) {
  const { bugs, falseAlarms, reviews, unfinished, seconds } = result;
  return (
    <Stats>
      <Stat
        label="Bugs found"
        value={bugs.of ? formatShare(bugs.count, bugs.of) : "–"}
        hint={
          bugs.of
            ? `${formatNumber(bugs.count)} of ${formatNumber(bugs.of)}`
            : "No bug to find, so no score"
        }
      />
      {/* An average of less than one is hard to picture, so this is how many there are. */}
      <Stat
        label="False alarms"
        value={formatNumber(Math.round(falseAlarms * reviews))}
        hint={`wrong findings in ${count(reviews, "review")}`}
      />
      <Stat
        label="Tokens"
        value={formatShort(tokensOf(result))}
        hint={`and ${formatDuration(seconds * 1000)} for a review`}
      />
      <Stat label="Cost" value={cost} hint="estimated, for all of it" />
      <Stat
        label="No result"
        value={formatNumber(unfinished)}
        hint={`of ${count(reviews, "review")}`}
      />
    </Stats>
  );
}

/** What its models were told. With more than one version, that changed while it ran. */
const Versions = ({ versions }: { versions: string[] }) =>
  versions.length ? (
    <span className="flex flex-wrap gap-x-4">
      {versions.map((version) => (
        <InstructionsLink key={version} version={version} exact />
      ))}
    </span>
  ) : (
    <span className="text-muted-foreground">Not known yet</span>
  );

/** How far it is, or why it stands still and what to do about that. */
function Status({ evaluation }: { evaluation: Detail }) {
  const { trials, state, kind, used, tokenLimit } = evaluation;
  const { text, ...word } = evaluationWord(evaluation);
  const { over, all } = countsOf(trials);
  return (
    <Panel className="grid gap-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
        <State word={word} />
        <span className="text-muted-foreground tabular-nums">
          {[
            `${formatNumber(over)} of ${formatNumber(all)} ${kind === "judges" ? "gradings" : "reviews"}`,
            trials.failed && `${formatNumber(trials.failed)} failed`,
            state === "running" && trials.running && `${formatNumber(trials.running)} running`,
            tokenLimit && `${formatShort(used)} of ${formatShort(tokenLimit)} tokens`,
          ]
            .filter(Boolean)
            .join(", ")}
        </span>
      </div>
      <Progress trials={trials} state={state} label="How far it is" />
      {text && <p className="max-w-3xl text-muted-foreground">{text}</p>}
      {state !== "running" && <Continue evaluation={evaluation} />}
    </Panel>
  );
}
