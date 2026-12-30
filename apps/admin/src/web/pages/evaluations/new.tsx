import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { Page, PageHeader, Panel, Section } from "@/components/page";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { post, useApi, type Json } from "@/lib/api";
import { modelsOf, quickOf, titleOf } from "@/lib/evaluations";
import { useFilters } from "@/lib/filters";
import { formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { CaseChoice } from "./case-choice";
import { ABOVE } from "./frame";
import { ModelChoice } from "./model-choice";
import { Start } from "./start";

const MODELS = 12;
const TRIES = [1, 2, 3, 4, 5].map((tries) => ({ value: String(tries), label: String(tries) }));
const KINDS = [
  { value: "reviews", label: "As reviewers" },
  { value: "judges", label: "As judges" },
];
const ABOUT: Record<EvaluationKind, string> = {
  reviews:
    "Each model reviews each pull request, just as auto review would. A judge then compares what it found with the bugs that are known.",
  judges:
    "Each model grades findings whose grade is known: some report a planted bug, others only sound like it. That shows which of them can be trusted as the judge of other evaluations.",
};

/** What the form begins with. */
interface Choices {
  models: Contender[];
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
      models: modelsOf(earlier)
        .filter(({ model }) => models.includes(model))
        .map(({ model, effort }) => ({ model, effort })),
      cases: there.filter(({ id }) => had.has(id)).map(({ id }) => id),
      repeats: Math.max(1, ...earlier.cells.map(({ repeat }) => repeat)),
      judge: earlier.judge && models.includes(earlier.judge) ? earlier.judge : judge,
      tokenLimit: earlier.tokenLimit,
      name: earlier.name,
    };
  }
  return {
    // The others are compared with what is used now.
    models: kind === "judges" ? [{ model: judge, effort: null }] : inUse ? [inUse] : [],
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
      <PageHeader above={ABOVE} title="New evaluation" description={ABOUT[kind]} />
      <RunnerNotice />
      <div className="flex flex-wrap items-center gap-3">
        Try models
        <Segments
          label="What the models do"
          options={KINDS}
          value={kind}
          onChange={(value) =>
            set({ like: undefined, kind: value === "judges" ? value : undefined })
          }
        />
      </div>
      <Loaded query={setup}>
        {(setup) =>
          // One that was deleted meanwhile leaves the form as it always begins.
          (!like || !earlier.isPending) && (
            <Form
              key={`${kind} ${like}`}
              kind={kind}
              setup={setup}
              start={choicesOf(setup, kind, earlier.data)}
            />
          )
        }
      </Loaded>
    </Page>
  );
}

function Form({
  kind,
  setup,
  start,
}: {
  kind: EvaluationKind;
  setup: Json<Setup>;
  start: Choices;
}) {
  const [models, setModels] = useState(start.models);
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
  const tokenLimit = limitOf(limit);
  const trials = models.length * cases.size * repeats;
  const possible = setup.cases.filter((test) => !judging || canJudge(test));

  const create = useMutation({
    mutationFn: (input: NewEvaluation) => post<{ id: string }>("/evaluations", input),
    onSuccess: async ({ id }) => {
      await navigate(to.evaluation(id));
      void client.invalidateQueries({ queryKey: ["/evaluations"] });
    },
  });
  const missing = !models.length
    ? "Choose at least one model."
    : models.length > MODELS
      ? `One evaluation can have ${MODELS} models.`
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
        if (missing || tokenLimit === undefined || create.isPending) return;
        create.mutate({
          name: name.trim(),
          kind,
          models,
          repeats,
          tokenLimit,
          judge: grader,
          cases: [...cases],
        });
      }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
        <Section
          title="Models"
          description={
            judging
              ? "A judge always thinks as much as is good for grading."
              : "The same model with more effort thinks longer, and counts as another one."
          }
        >
          <ModelChoice setup={setup} judging={judging} chosen={models} onChange={setModels} />
        </Section>
        <Section
          title="Pull requests"
          description="All of their bugs are known. Some have none, so that false alarms show as well."
          actions={<Presets cases={possible} chosen={cases} onChange={setCases} />}
        >
          <CaseChoice cases={possible} chosen={cases} onChange={setCases} />
        </Section>
        <Section title="How to run it">
          <Panel className="grid gap-x-10 gap-y-6 p-4 md:grid-cols-2">
            <Field
              label="Tries for each pull request"
              hint="A model does not say the same twice. One try shows large differences between models. Three show those that are half as large."
            >
              <Segments
                label="Tries for each pull request"
                options={TRIES}
                value={String(repeats)}
                onChange={(value) => setRepeats(Number(value))}
              />
            </Field>
            {!judging && (
              <Field
                label="Judge"
                hint="Grades all findings, without knowing whose they are. Scores can only be compared if the judge is the same."
              >
                <Select value={judge} onValueChange={setJudge}>
                  <SelectTrigger aria-label="Judge" className="max-w-full bg-card">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="start">
                    {setup.models.map((model) => (
                      <SelectItem key={model} value={model}>
                        {model}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {models.some(({ model }) => model === judge) && (
                  <p className="text-warning">
                    This model also reviews here, so it grades its own findings among the others.
                    With another judge nobody can say that this favours it.
                  </p>
                )}
              </Field>
            )}
            <Field
              label="Token limit"
              htmlFor={`${id}-limit`}
              hint="It starts nothing more once it has used this many. It can go on later."
            >
              <LimitInput id={`${id}-limit`} value={limit} onChange={setLimit} />
            </Field>
            <Field
              label="Name"
              htmlFor={`${id}-name`}
              hint="Such as what you want to find out. Without one it is called after its models."
            >
              <Input
                id={`${id}-name`}
                maxLength={120}
                autoComplete="off"
                className="bg-card"
                placeholder={models.length ? titleOf({ name: "", kind, models }) : undefined}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          </Panel>
        </Section>
      </div>
      <Start
        setup={setup}
        chosen={{
          models,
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

/** Common choices of pull requests, for whoever does not want to go through all of them. */
function Presets({
  cases,
  chosen,
  onChange,
}: {
  cases: Json<Setup>["cases"];
  chosen: Set<string>;
  onChange: (chosen: Set<string>) => void;
}) {
  const presets = {
    all: cases.filter(({ size }) => size === null),
    quick: quickOf(cases),
  };
  const isChosen = (tests: typeof cases) =>
    tests.length === chosen.size && tests.every(({ id }) => chosen.has(id));
  const current = (["all", "quick"] as const).find((name) => isChosen(presets[name]));
  return (
    <Segments
      label="Common choices"
      options={[
        { value: "all", label: "All", count: presets.all.length },
        { value: "quick", label: "A quick selection", count: presets.quick.length },
      ]}
      value={current}
      onChange={(name) =>
        onChange(new Set(presets[name as keyof typeof presets].map(({ id }) => id)))
      }
    />
  );
}
