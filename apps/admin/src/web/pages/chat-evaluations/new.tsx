import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useNavigate } from "react-router";
import type {
  ChatEvaluationDetail,
  ChatEvaluationKind,
  ChatSetup,
  NewChatEvaluation,
} from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { ModelCards } from "@/components/evaluations/model-cards";
import { WITH_START } from "@/components/evaluations/start-box";
import { Field } from "@/components/field";
import { Segments } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { MoreOptions } from "@/components/more-options";
import { OptionCards } from "@/components/option-cards";
import { Page, Section } from "@/components/page";
import { Input } from "@/components/ui/input";
import { post, useApi, type Json } from "@/lib/api";
import { useApp } from "@/lib/app-info";
import { chatsOf } from "@/lib/chat-evaluations/names";
import { useFilters } from "@/lib/filters";
import { count, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { ChatRunnerNotice } from "./frame";
import { Start } from "./start";
import { TestChoice } from "./test-choice";

type Setup = Json<ChatSetup>;

const TRIES = [1, 2, 3, 4, 5].map((tries) => ({ value: String(tries), label: String(tries) }));
const KINDS: { value: ChatEvaluationKind; label: string; text: string }[] = [
  {
    value: "chats",
    label: "Check the chats",
    text: "Does everything work, and how well does a model do?",
  },
  { value: "judges", label: "Try a judge", text: "Can a model be trusted to grade?" },
];

/** What the form begins with. */
interface Choices {
  model: string;
  person: string;
  judge: string;
  tests: string[];
  tries: number;
  name: string;
}

function choicesOf(
  { available, usual, last, tests }: Setup,
  earlier?: Json<ChatEvaluationDetail>,
): Choices {
  const known = (model: string | null | undefined) =>
    model && available.includes(model) ? model : undefined;
  const had = earlier?.kind === "chats" && new Set(earlier.rows.map(({ id }) => id));
  return {
    model: known(earlier?.model) ?? usual,
    // The same ones as last time, or the numbers cannot be compared.
    person: known(earlier?.person) ?? known(last?.person) ?? usual,
    judge: known(earlier?.judge) ?? known(last?.judge) ?? usual,
    tests: tests.filter(({ id }) => !had || had.has(id)).map(({ id }) => id),
    tries: earlier?.tries ?? 1,
    name: earlier?.name ?? "",
  };
}

export function NewChatEvaluationPage() {
  const { deployed } = useApp();
  const { get, set } = useFilters();
  const like = get("like");
  const setup = useApi<ChatSetup>("/chat-evaluations/setup");
  const earlier = useApi<ChatEvaluationDetail>(
    `/chat-evaluations/${like}`,
    {},
    { enabled: !!like, keep: false },
  );
  const kind = earlier.data?.kind ?? (get("kind") === "judges" ? "judges" : "chats");
  return (
    <Page
      title="New evaluation"
      tab="New evaluation of the chats"
      note={
        deployed
          ? "It runs with the version of the app that is deployed here."
          : "It runs with the code that is checked out here."
      }
    >
      <ChatRunnerNotice />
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
                start={choicesOf(setup, earlier.data)}
              />
            </>
          )
        }
      </Loaded>
    </Page>
  );
}

const AGENT = "Which model answers?";
const PERSON = "Who plays the person?";
const JUDGE = "Who grades the long chats?";
const CANDIDATE = "Which model?";

function Form({ kind, setup, start }: { kind: ChatEvaluationKind; setup: Setup; start: Choices }) {
  const { available, usual, last, tests } = setup;
  const [model, setModel] = useState(start.model);
  const [person, setPerson] = useState(start.person);
  const [judge, setJudge] = useState(start.judge);
  const [chosen, setChosen] = useState(() => new Set(start.tests));
  const [tries, setTries] = useState(start.tries);
  const [name, setName] = useState(start.name);
  const id = useId();
  const client = useQueryClient();
  const navigate = useNavigate();
  const judging = kind === "judges";
  const mine = tests.filter((test) => chosen.has(test.id));
  const long = mine.filter((test) => test.long).length;
  /** Only long chats have somebody who is played, and need grades. */
  const played = !judging && long > 0;

  const create = useMutation({
    mutationFn: (input: NewChatEvaluation) => post<{ id: string }>("/chat-evaluations", input),
    onSuccess: async ({ id }) => {
      await navigate(to.chatEvaluation(id));
      void client.invalidateQueries({ queryKey: ["/chat-evaluations"] });
    },
  });
  const missing = !judging && !chosen.size ? "Choose at least one test chat." : undefined;

  return (
    <form
      className={WITH_START}
      onSubmit={(event) => {
        event.preventDefault();
        if (missing || create.isPending) return;
        const base = { name: name.trim(), tries };
        create.mutate(
          judging
            ? { ...base, kind, judge }
            : {
                ...base,
                kind,
                model,
                person: played ? person : null,
                judge: played ? judge : null,
                tests: [...chosen],
              },
        );
      }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
        {judging ? (
          <Section
            title={CANDIDATE}
            description={`It grades ${count(setup.labelled, "chat")} for which we already know the right grade. You then see how often it was right.`}
          >
            <ModelCards
              label={CANDIDATE}
              models={available}
              chosen={judge}
              note={(model) => model === last?.judge && "used last time"}
              onChange={setJudge}
            />
          </Section>
        ) : (
          <>
            <Section title={AGENT}>
              <ModelCards
                label={AGENT}
                models={available}
                chosen={model}
                note={(model) => model === usual && "the default for chats"}
                onChange={setModel}
              />
            </Section>
            <Section title="Which test chats?">
              <Extent setup={setup} chosen={chosen} onChange={setChosen} />
            </Section>
          </>
        )}
        {played && (
          <>
            <Section
              title={PERSON}
              description={
                last?.person && last.person !== person ? (
                  <Warning>
                    {`Your last evaluation used ${modelName(last.person)} here. If you change it, you cannot fairly compare the two evaluations.`}
                  </Warning>
                ) : (
                  "This model writes the messages in the long chats. Use the same one each time, so you can compare evaluations."
                )
              }
            >
              <ModelCards
                label={PERSON}
                models={available}
                chosen={person}
                note={(model) => model === last?.person && "used last time"}
                onChange={setPerson}
              />
            </Section>
            <Section
              title={JUDGE}
              description={
                judge === model ? (
                  <Warning>
                    This model also answers the chats, so it would grade its own work and may be too
                    kind. Pick a different one.
                  </Warning>
                ) : last?.judge && last.judge !== judge ? (
                  <Warning>
                    {`Your last evaluation used ${modelName(last.judge)} here. If you change it, you cannot fairly compare the two evaluations.`}
                  </Warning>
                ) : (
                  "This model decides how good each long chat was. Use the same one each time, so you can compare evaluations."
                )
              }
            >
              <ModelCards
                label={JUDGE}
                models={available}
                chosen={judge}
                note={(model) => model === last?.judge && "used last time"}
                onChange={setJudge}
              />
            </Section>
          </>
        )}
        <MoreOptions open={start.tries > 1}>
          <Field
            label={judging ? "Tries for each chat" : "Tries for each test chat"}
            hint={
              judging
                ? "More tries give a more reliable result, but cost more."
                : "A model does not answer the same way twice, so three tries show more than one. A short chat that fails is always tried again."
            }
          >
            <Segments
              label={judging ? "Tries for each chat" : "Tries for each test chat"}
              options={TRIES}
              value={String(tries)}
              onChange={(value) => setTries(Number(value))}
            />
          </Field>
          <Field
            label="Name"
            htmlFor={`${id}-name`}
            hint="Optional. For example, what you changed. If you leave it empty, it gets the name of the model."
          >
            <Input
              id={`${id}-name`}
              maxLength={120}
              autoComplete="off"
              className="bg-card"
              placeholder={modelName(judging ? judge : model)}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        </MoreOptions>
      </div>
      <Start
        setup={setup}
        chosen={{
          kind,
          tests: mine,
          tries,
          model: judging ? null : model,
          person: played ? person : null,
          judge: judging || played ? judge : null,
        }}
        missing={missing}
        pending={create.isPending}
        error={create.error}
      />
    </form>
  );
}

const Warning = ({ children }: { children: string }) => (
  <span className="text-warning">{children}</span>
);

type ExtentName = "short" | "long" | "full" | "own";

/** Which of them. Few need to see their list. */
function Extent({
  setup: { areas, tests },
  chosen,
  onChange,
}: {
  setup: Setup;
  chosen: Set<string>;
  onChange: (chosen: Set<string>) => void;
}) {
  const presets = {
    full: tests,
    short: tests.filter(({ long }) => !long),
    long: tests.filter(({ long }) => long),
  };
  const now = (["full", "short", "long"] as const).find(
    (name) =>
      presets[name].length === chosen.size && presets[name].every(({ id }) => chosen.has(id)),
  );
  const [own, setOwn] = useState(!now);
  return (
    <>
      <OptionCards<ExtentName>
        label="Which test chats?"
        options={[
          {
            value: "full",
            label: "Full",
            text: `${chatsOf({ short: presets.short.length, long: presets.long.length })}. Use this before a decision.`,
          },
          {
            value: "short",
            label: "Short chats",
            text: `${formatNumber(presets.short.length)} of them. Checks that everything works.`,
          },
          {
            value: "long",
            label: "Long chats",
            text: `${formatNumber(presets.long.length)} of them. Shows how well longer conversations go.`,
          },
          {
            value: "own",
            label: "My own choice",
            text: own ? `${formatNumber(chosen.size)} chosen` : "Pick them from the list",
          },
        ]}
        value={own ? "own" : (now ?? "own")}
        onChange={(name) => {
          setOwn(name === "own");
          if (name !== "own") onChange(new Set(presets[name].map(({ id }) => id)));
        }}
      />
      {own && <TestChoice areas={areas} tests={tests} chosen={chosen} onChange={onChange} />}
    </>
  );
}
