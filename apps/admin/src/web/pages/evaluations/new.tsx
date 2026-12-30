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
import { count, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { CaseChoice } from "./case-choice";
import { ModelChoice } from "./model-choice";
import { Start } from "./start";

const MODELS = 12;
const TRIES = [1, 2, 3, 4, 5].map((tries) => ({ value: String(tries), label: String(tries) }));
type Mode = "one" | "compare" | "judges";
const MODES: { value: Mode; label: string; text: string }[] = [
  { value: "one", label: "Check one model", text: "How well does it review?" },
  { value: "compare", label: "Compare models", text: "Which of them reviews best?" },
  { value: "judges", label: "Try judges", text: "Which can be trusted to grade?" },
];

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

/** What an evaluation asked, so that one like it begins with the same question. */
const modeOf = (earlier: Json<EvaluationDetail>): Mode =>
  earlier.kind === "judges" ? "judges" : modelsOf(earlier).length > 1 ? "compare" : "one";

export function NewEvaluationPage() {
  const { get, set } = useFilters();
  const like = get("like");
  const setup = useApi<Setup>("/evaluations/setup");
  const earlier = useApi<EvaluationDetail>(
    `/evaluations/${like}`,
    {},
    { enabled: !!like, keep: false },
  );
  const asked = MODES.find(({ value }) => value === get("kind"))?.value ?? "one";
  const mode = earlier.data ? modeOf(earlier.data) : asked;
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
                  options={MODES}
                  value={mode}
                  onChange={(mode) =>
                    set({ like: undefined, kind: mode === "one" ? undefined : mode })
                  }
                />
              </Section>
              <Form
                key={`${mode} ${like}`}
                mode={mode}
                setup={setup}
                start={choicesOf(setup, mode === "judges" ? "judges" : "reviews", earlier.data)}
              />
            </>
          )
        }
      </Loaded>
    </Page>
  );
}

const WHICH = { one: "Which model?", compare: "Which models?", judges: "Which models?" };

function Form({ mode, setup, start }: { mode: Mode; setup: Json<Setup>; start: Choices }) {
  const [models, setModels] = useState(start.models);
  const [cases, setCases] = useState(new Set(start.cases));
  const [repeats, setRepeats] = useState(start.repeats);
  const [judge, setJudge] = useState(start.judge);
  const [limit, setLimit] = useState(limitText(start.tokenLimit));
  const [name, setName] = useState(start.name);
  const id = useId();
  const client = useQueryClient();
  const navigate = useNavigate();
  const judging = mode === "judges";
  const kind: EvaluationKind = judging ? "judges" : "reviews";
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
    ? mode === "one"
      ? "Choose a model."
      : "Choose at least one model."
    : mode === "compare" && models.length < 2
      ? "Choose another model to compare it with."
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
        <Section title={WHICH[mode]}>
          <ModelChoice
            label={WHICH[mode]}
            mode={mode}
            setup={setup}
            chosen={models}
            onChange={setModels}
          />
        </Section>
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
              hint="More tries tell models apart that are close to each other."
            >
              <Segments
                label="Tries for each pull request"
                options={TRIES}
                value={String(repeats)}
                onChange={(value) => setRepeats(Number(value))}
              />
            </Field>
            {!judging && (
              <Field label="Judge" hint="Scores can only be compared if the judge is the same.">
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
                    This model also reviews here, so it grades its own findings.
                  </p>
                )}
              </Field>
            )}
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
              hint="Without one it is called after its models."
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
        </details>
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
