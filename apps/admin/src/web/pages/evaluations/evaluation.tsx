import { FileTextIcon } from "lucide-react";
import { Link, useParams } from "react-router";
import type { EvaluationDetail } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { InstructionsLink, Progress, RunnerNotice, useRunner } from "@/components/evaluation-bits";
import { Fact, Facts } from "@/components/facts";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, Intro, Panel, Section, Actions } from "@/components/page";
import { State } from "@/components/state";
import { Ago } from "@/components/time";
import { Button } from "@/components/ui/button";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { conclusionOf, countsOf, leftOf, modelsOf, sizeOf, titleOf } from "@/lib/evaluations";
import { formatMinutes, formatNumber, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { evaluationWord } from "@/lib/words";
import { Continue, EvaluationActions } from "./actions";
import { ByGroup } from "./by-group";
import { ChangeSize } from "./change-size";
import { FoundBy } from "./found-by";
import { JudgeTable, MisjudgedList } from "./judges";
import { Matrix } from "./matrix";
import { Ranking } from "./ranking";
import { TokensAndScore } from "./tokens-and-score";

type Detail = Json<EvaluationDetail>;

const titled = (evaluation: Detail) => titleOf({ ...evaluation, models: modelsOf(evaluation) });

export function EvaluationPage() {
  const { id = "" } = useParams();
  const query = useApi<EvaluationDetail>(
    `/evaluations/${id}`,
    {},
    { every: (last) => (last?.state === "running" ? LIVE_MS : 6 * LIVE_MS), keep: false },
  );
  return (
    <Page title={query.data ? titled(query.data) : "An evaluation"}>
      <Loaded query={query} single>
        {(evaluation) => <Evaluation evaluation={evaluation} />}
      </Loaded>
    </Page>
  );
}

function Evaluation({ evaluation }: { evaluation: Detail }) {
  const { kind, judge, startedBy, createdAt, state, trials, used, judgeTokens } = evaluation;
  const { results, cases, cells, judges, misjudged, instructions } = evaluation;
  const repeats = Math.max(1, ...cells.map(({ repeat }) => repeat));
  const byJudge = judgeTokens.input + judgeTokens.output;
  const conclusion = conclusionOf(results);
  const sizes = cases.filter(({ size }) => size !== null);
  const usual = cases.filter(({ size }) => size === null);
  const of = (tests: typeof cases) => {
    const ids = new Set(tests.map(({ id }) => id));
    return cells.filter(({ caseId }) => ids.has(caseId));
  };
  return (
    <>
      <Intro>
        {sizeOf({ models: modelsOf(evaluation), cases: cases.length, repeats })}. Started{" "}
        <Ago at={createdAt} />
        {startedBy && ` by ${startedBy}`}
      </Intro>
      <Actions>
        {kind === "reviews" && trials.done > 0 && (
          <Button asChild>
            <Link to={to.report({ of: evaluation.id })}>
              <FileTextIcon />
              Report
            </Link>
          </Button>
        )}
        <EvaluationActions evaluation={evaluation} />
      </Actions>
      {state !== "finished" && <RunnerNotice />}
      {(state !== "finished" || trials.failed > 0) && <Status evaluation={evaluation} />}
      {conclusion && (
        <Panel className="p-4">
          <p className="max-w-3xl text-sm">
            {state === "running" && <span className="text-muted-foreground">So far: </span>}
            {conclusion}
          </p>
        </Panel>
      )}
      {kind === "judges" ? (
        <>
          <Section title="How reliable they are">
            <JudgeTable judges={judges} />
          </Section>
          {trials.done > 0 && <MisjudgedList misjudged={misjudged} />}
        </>
      ) : trials.done ? (
        <>
          {usual.length > 0 && (
            <Section title="How they compare">
              <Ranking results={results} />
            </Section>
          )}
          <ByGroup results={results} />
          <ChangeSize results={results} />
          {usual.length > 0 && (
            <>
              <TokensAndScore results={results} />
              <FoundBy results={results} />
            </>
          )}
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
          models={results}
          cases={usual}
          cells={of(usual)}
        />
      )}
      {kind === "reviews" && sizes.length > 0 && (
        <Matrix
          title="The same bugs in ever larger changes"
          description="These do not count in the score."
          models={results}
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
        {results.some(({ model }) => model === judge) && (
          <p className="max-w-3xl text-muted-foreground">
            The judge is also one of the models, so it graded its own findings. That can favour it.
          </p>
        )}
      </Section>
    </>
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
  const { trials, state, stopped, kind, used, tokenLimit } = evaluation;
  const { data: runner } = useRunner();
  const { text, ...word } = evaluationWord(evaluation);
  const { over, all } = countsOf(trials);
  const left = state === "running" && !stopped && runner ? leftOf(evaluation, runner.atOnce) : null;
  return (
    <Panel className="grid gap-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
        <State word={word} />
        <span className="text-muted-foreground tabular-nums">
          {[
            `${formatNumber(over)} of ${formatNumber(all)} ${kind === "judges" ? "gradings" : "reviews"}`,
            trials.failed && `${formatNumber(trials.failed)} failed`,
            left !== null && `about ${formatMinutes(left)} to go`,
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
