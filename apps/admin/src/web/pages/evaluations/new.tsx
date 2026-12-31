import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRightIcon } from "lucide-react";
import { useId, useState } from "react";
import { useNavigate } from "react-router";
import type {
  Contender,
  EvaluationDetail,
  EvaluationKind,
  NewEvaluation,
  Setup,
} from "@af/admin-api";
import { RunnerNotice } from "@/components/evaluation-bits";
import { Field } from "@/components/field";
import { Segments } from "@/components/filters";
import { LimitInput, limitOf, limitText } from "@/components/limit-input";
import { Loaded } from "@/components/loaded";
import { OptionCards } from "@/components/option-cards";
import { Page, Panel, Section } from "@/components/page";
import { Input } from "@/components/ui/input";
import { post, useApi, type Json } from "@/lib/api";
import { quickOf, titleOf } from "@/lib/evaluations";
import { useFilters } from "@/lib/filters";
import { count, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { CaseChoice } from "./case-choice";
import { JudgeChoice, ModelChoice } from "./model-choice";
import { Start } from "./start";

const TRIES = [1, 2, 3, 4, 5].map((tries) => ({ value: String(tries), label: String(tries) }));
const KINDS: { value: EvaluationKind; label: string; text: string }[] = [
  { value: "reviews", label: "Check a reviewer", text: "How well does a model review?" },
  { value: "judges", label: "Try a judge", text: "Can a model be trusted to grade?" },
];

/** What the form begins with. */
interface Choices {
  contender: Contender | null;
  cases: string[];
  repeats: number;
  judge: string;
  tokenLimit: number | null;
  name: string;
}

/** Findings on it have a known grade, so that a judge can be tried on them. */
const canJudge = ({ size, labelled }: Setup["cases"][number]) => size === null && labelled > 0;

function choicesOf(
  { models, inUse, judge, cases }: Json<Setup>,
  kind: EvaluationKind,
  earlier?: Json<EvaluationDetail>,
): Choices {
  const there = cases.filter((test) => (kind === "judges" ? canJudge(test) : true));
  if (earlier) {
    const had = new Set(earlier.cases.map(({ id }) => id));
    return {
      contender: models.includes(earlier.model)
        ? { model: earlier.model, effort: earlier.effort }
        : null,
      cases: there.filter(({ id }) => had.has(id)).map(({ id }) => id),
      repeats: Math.max(1, ...earlier.cells.map(({ repeat }) => repeat)),
      judge: earlier.judge && models.includes(earlier.judge) ? earlier.judge : judge,
      tokenLimit: earlier.tokenLimit,
      name: earlier.name,
    };
  }
  return {
    // What is used now is what one most wants to know about.
    contender: kind === "judges" ? { model: judge, effort: null } : inUse,
    cases: there.filter(({ size }) => size === null).map(({ id }) => id),
    repeats: 1,
    judge,
    tokenLimit: null,
    name: "",
  };
}

export function NewEvaluationPage() {
  const { get, set } = useFilters();
  const like = get("like");
  const setup = useApi<Setup>("/evaluations/setup");
  const earlier = useApi<EvaluationDetail>(
    `/evaluations/${like}`,
    {},
    { enabled: !!like, keep: false },
  );
  const kind = earlier.data?.kind ?? (get("kind") === "judges" ? "judges" : "reviews");
  return (
    <Page title="New evaluation">
      <RunnerNotice />
      <Loaded query={setup}>
        {(setup) =>
          // One that was deleted meanwhile leaves the form as it always begins.
          (!like || !earlier.isPending) && (
            <>
              <Section title="What do you want to know?">
                <OptionCards
                  label="What do you want to know?"
                  options={KINDS}
                  value={kind}
                  onChange={(kind) =>
                    set({ like: undefined, kind: kind === "judges" ? kind : undefined })
                  }
                />
              </Section>
              <Form
                key={`${kind} ${like}`}
                kind={kind}
                setup={setup}
                start={choicesOf(setup, kind, earlier.data)}
              />
            </>
          )
        }
      </Loaded>
    </Page>
  );
}

const WHICH = "Which model?";
const JUDGE = "Who grades the findings?";

function Form({
  kind,
  setup,
  start,
}: {
  kind: EvaluationKind;
  setup: Json<Setup>;
  start: Choices;
}) {
  const [contender, setContender] = useState(start.contender);
  const [cases, setCases] = useState(new Set(start.cases));
  const [repeats, setRepeats] = useState(start.repeats);
  const [judge, setJudge] = useState(start.judge);
  const [limit, setLimit] = useState(limitText(start.tokenLimit));
  const [name, setName] = useState(start.name);
  const id = useId();
  const client = useQueryClient();
  const navigate = useNavigate();
  const judging = kind === "judges";
  const grader = judging ? null : judge;
  const itself = contender?.model === judge;
  const tokenLimit = limitOf(limit);
  const trials = cases.size * repeats;
  const possible = setup.cases.filter((test) => !judging || canJudge(test));

  const create = useMutation({
    mutationFn: (input: NewEvaluation) => post<{ id: string }>("/evaluations", input),
    onSuccess: async ({ id }) => {
      await navigate(to.evaluation(id));
      void client.invalidateQueries({ queryKey: ["/evaluations"] });
    },
  });
  const missing = !contender
    ? "Choose a model."
    : !cases.size
      ? "Choose at least one pull request."
      : trials > setup.most
        ? `One evaluation can have ${formatNumber(setup.most)} reviews. These are ${formatNumber(trials)}.`
        : tokenLimit === undefined
          ? "The token limit is not a number."
          : undefined;

  return (
    <form
      className="grid grid-cols-[minmax(0,1fr)] items-start gap-8 xl:grid-cols-[minmax(0,1fr)_20rem]"
      onSubmit={(event) => {
        event.preventDefault();
        if (!contender || missing || tokenLimit === undefined || create.isPending) return;
        create.mutate({
          name: name.trim(),
          kind,
          ...contender,
          repeats,
          tokenLimit,
          judge: grader,
          cases: [...cases],
        });
      }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
        <Section title={WHICH}>
          <ModelChoice
            label={WHICH}
            judging={judging}
            setup={setup}
            chosen={contender}
            onChange={setContender}
          />
        </Section>
        {!judging && (
          <Section
            title={JUDGE}
            description={<AboutJudge itself={itself} usual={judge === setup.judge} />}
          >
            <JudgeChoice label={JUDGE} setup={setup} judge={judge} onChange={setJudge} />
          </Section>
        )}
        <Section title="How thoroughly?">
          <Extent cases={possible} chosen={cases} onChange={setCases} />
        </Section>
        <details
          className="group"
          open={start.repeats > 1 || start.tokenLimit !== null || undefined}
        >
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 text-sm font-medium outline-none focus-visible:ring-1 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon
              aria-hidden="true"
              className="size-4 text-muted-foreground transition-transform group-open:rotate-90"
            />
            More options
          </summary>
          <Panel className="mt-3 grid gap-x-10 gap-y-6 p-4 md:grid-cols-2">
            <Field
              label="Tries for each pull request"
              hint="With more of them, less is left to chance."
            >
              <Segments
                label="Tries for each pull request"
                options={TRIES}
                value={String(repeats)}
                onChange={(value) => setRepeats(Number(value))}
              />
            </Field>
            <Field
              label="Token limit"
              htmlFor={`${id}-limit`}
              hint="It stops there, and can go on later."
            >
              <LimitInput id={`${id}-limit`} value={limit} onChange={setLimit} />
            </Field>
            <Field
              label="Name"
              htmlFor={`${id}-name`}
              hint="Without one it is called after its model."
            >
              <Input
                id={`${id}-name`}
                maxLength={120}
                autoComplete="off"
                className="bg-card"
                placeholder={contender ? titleOf({ name: "", kind, ...contender }) : undefined}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          </Panel>
        </details>
      </div>
      <Start
        setup={setup}
        chosen={{
          contender,
          cases: [...cases],
          repeats,
          judge: grader,
          tokenLimit: tokenLimit ?? null,
        }}
        missing={missing}
        pending={create.isPending}
        error={create.error}
      />
    </form>
  );
}

/** What to know about the judge that is chosen. There is always a line, so that nothing moves. */
function AboutJudge({ itself, usual }: { itself: boolean; usual: boolean }) {
  if (itself || !usual)
    return (
      <span className="text-warning">
        {!itself
          ? "Its scores cannot be compared with the usual ones."
          : usual
            ? "It is also the reviewer, so it grades its own findings."
            : "It grades itself, and scores cannot be compared."}
      </span>
    );
  return "Keep the same judge, so that scores can be compared.";
}

type ExtentName = "quick" | "full" | "own";

/** How many of the pull requests. Few need to see their list. */
function Extent({
  cases,
  chosen,
  onChange,
}: {
  cases: Json<Setup>["cases"];
  chosen: Set<string>;
  onChange: (chosen: Set<string>) => void;
}) {
  const presets = {
    quick: quickOf(cases),
    full: cases.filter(({ size }) => size === null),
  };
  const isChosen = (tests: typeof cases) =>
    tests.length === chosen.size && tests.every(({ id }) => chosen.has(id));
  const [own, setOwn] = useState(!isChosen(presets.full) && !isChosen(presets.quick));
  const current: ExtentName = own ? "own" : isChosen(presets.full) ? "full" : "quick";
  return (
    <>
      <OptionCards<ExtentName>
        label="How thoroughly?"
        options={[
          {
            value: "quick",
            label: "Quick",
            text: `${count(presets.quick.length, "pull request")}, for a first impression`,
          },
          {
            value: "full",
            label: "Full",
            text: `${count(presets.full.length, "pull request")}, for a decision`,
          },
          {
            value: "own",
            label: "My own choice",
            text: own ? `${formatNumber(chosen.size)} chosen` : "Pick them from the list",
          },
        ]}
        value={current}
        onChange={(name) => {
          setOwn(name === "own");
          if (name !== "own") onChange(new Set(presets[name].map(({ id }) => id)));
        }}
      />
      {own && <CaseChoice cases={cases} chosen={chosen} onChange={onChange} />}
    </>
  );
}
