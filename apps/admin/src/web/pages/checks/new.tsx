import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PlayIcon } from "lucide-react";
import { useId, useState } from "react";
import { useNavigate } from "react-router";
import type { CheckRunDetail, CheckSetup, NewChecks } from "@af/admin-api";
import { Model } from "@/components/chat-bits";
import { Field } from "@/components/field";
import { Segments } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Page, Panel, Section } from "@/components/page";
import { Refusal } from "@/components/refusal";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { post, useApi, type Json } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { count } from "@/lib/format";
import { to } from "@/lib/links";
import { TestChoice } from "./test-choice";

const TRIES = [1, 3, 5].map((tries) => ({ value: String(tries), label: String(tries) }));
const AGAIN = [
  { value: "miss", label: "After a miss" },
  { value: "always", label: "Always" },
];

export function NewChecksPage() {
  const { get } = useFilters();
  const like = get("like");
  const setup = useApi<CheckSetup>("/checks/setup");
  const earlier = useApi<CheckRunDetail>(`/checks/${like}`, {}, { enabled: !!like, keep: false });
  return (
    <Page
      title="New run"
      tab="New run of test chats"
      note="It runs with the code that is checked out here."
    >
      <Loaded query={setup}>
        {(setup) =>
          // One that was deleted meanwhile leaves the form as it always begins.
          (!like || !earlier.isPending) && <Form key={like} setup={setup} earlier={earlier.data} />
        }
      </Loaded>
    </Page>
  );
}

function Form({
  setup: { models: all, usual, areas, tests },
  earlier,
}: {
  setup: Json<CheckSetup>;
  earlier: Json<CheckRunDetail> | undefined;
}) {
  const had = earlier && new Set(earlier.rows.map(({ id }) => id));
  const [models, setModels] = useState(
    () =>
      new Set(
        earlier?.models.map(({ model }) => model).filter((one) => all.includes(one)) ?? [usual],
      ),
  );
  const [chosen, setChosen] = useState(
    () => new Set(tests.filter(({ id }) => !had || had.has(id)).map(({ id }) => id)),
  );
  const [tries, setTries] = useState(earlier?.tries ?? 3);
  const [everyTry, setEveryTry] = useState(earlier?.everyTry ?? false);
  const [name, setName] = useState(earlier?.name ?? "");
  const id = useId();
  const client = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: (input: NewChecks) => post<{ id: string }>("/checks", input),
    onSuccess: async ({ id }) => {
      await navigate(to.checkRun(id));
      void client.invalidateQueries({ queryKey: ["/checks"] });
    },
  });
  const missing = !models.size
    ? "Choose at least one model."
    : !chosen.size
      ? "Choose at least one test chat."
      : undefined;
  // With one try, there is no other.
  const again = everyTry && tries > 1;
  const toggle = (model: string, on: boolean) =>
    setModels(new Set(all.filter((one) => (one === model ? on : models.has(one)))));
  return (
    <form
      className="grid grid-cols-[minmax(0,1fr)] gap-8"
      onSubmit={(event) => {
        event.preventDefault();
        if (missing || create.isPending) return;
        create.mutate({
          name: name.trim(),
          models: [...models],
          tests: [...chosen],
          tries,
          everyTry: again,
        });
      }}
    >
      <Section title="Models" description="One is enough to see whether the app works.">
        <Panel>
          <ul className="divide-y">
            {all.map((model) => (
              <li key={model}>
                <label className="flex cursor-pointer items-start gap-3 px-4 py-2.5 hover:bg-foreground/[0.03]">
                  <Checkbox
                    className="mt-0.5"
                    checked={models.has(model)}
                    onCheckedChange={(on) => toggle(model, on === true)}
                  />
                  <span>
                    <Model model={model} among={all} />
                    {model === usual && (
                      <span className="block text-muted-foreground">Chats begin with it</span>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </Panel>
      </Section>
      <Section title="Test chats">
        <TestChoice areas={areas} tests={tests} chosen={chosen} onChange={setChosen} />
      </Section>
      <Section title="How to run it">
        <Panel className="grid gap-x-10 gap-y-6 p-4 md:grid-cols-2">
          <Field label="Tries" hint="The majority of the tries decides.">
            <Segments
              label="Tries"
              options={TRIES}
              value={String(tries)}
              onChange={(value) => setTries(Number(value))}
            />
          </Field>
          {tries > 1 && (
            <Field
              label="Try again"
              hint={
                everyTry
                  ? `Holds each test chat ${tries} times. It shows what works only sometimes, as before a release.`
                  : "A test chat that passes at once is done."
              }
            >
              <Segments
                label="Try again"
                options={AGAIN}
                value={everyTry ? "always" : "miss"}
                onChange={(value) => setEveryTry(value === "always")}
              />
            </Field>
          )}
          <Field
            label="Name"
            htmlFor={`${id}-name`}
            hint="Such as what you have changed. It can be left empty."
          >
            <Input
              id={`${id}-name`}
              maxLength={120}
              autoComplete="off"
              className="bg-card"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        </Panel>
      </Section>
      <div className="sticky bottom-0 z-20 -mx-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-y-2 border-foreground bg-card px-4 py-3 md:mx-0 md:border-2">
        <p role="status" className="text-sm font-medium">
          {missing ??
            `${count(chosen.size, "test chat")} with ${count(models.size, "model")}${again ? `, ${tries} times each` : ""}`}
        </p>
        <Button type="submit" size="lg" disabled={!!missing || create.isPending}>
          <PlayIcon />
          {create.isPending ? "Starting…" : "Start"}
        </Button>
        <Refusal error={create.error} className="w-full" />
      </div>
    </form>
  );
}
