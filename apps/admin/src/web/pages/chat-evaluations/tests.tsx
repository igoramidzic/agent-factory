import type { ReactNode } from "react";
import type { ChatSetup } from "@af/admin-api";
import { FilterRow, Choice } from "@/components/filters";
import { Fold } from "@/components/fold";
import { Loaded } from "@/components/loaded";
import { Page, Panel, Section } from "@/components/page";
import { useApi, type Json } from "@/lib/api";
import { grouped, listOf } from "@/lib/evaluations";
import { useFilters } from "@/lib/filters";
import { count } from "@/lib/format";

type Test = Json<ChatSetup>["tests"][number];

/** What the chats are tested with, and what has to hold in each. */
export function TestChatsPage() {
  const filters = useFilters();
  const query = useApi<ChatSetup>("/chat-evaluations/setup");
  const kind = filters.get("kind") === "short" ? "short" : "long";
  return (
    <Page title="Test chats">
      <Loaded query={query}>
        {({ areas, tests }) => {
          const [long, short] = [
            tests.filter((test) => test.long),
            tests.filter((test) => !test.long),
          ];
          return (
            <>
              <FilterRow>
                <Choice
                  filters={filters}
                  name="kind"
                  label="Which test chats"
                  options={[
                    { value: "long", label: "Long", count: long.length },
                    { value: "short", label: "Short", count: short.length },
                  ]}
                />
              </FilterRow>
              {kind === "long" ? (
                <Section
                  title="Long chats"
                  description="A model plays a person who works on something with the agent for many messages. The test looks at what came of it, and a judge at the rest."
                >
                  <Panel className="divide-y">
                    {long.map((test) => (
                      <Long key={test.id} test={test} />
                    ))}
                  </Panel>
                </Section>
              ) : (
                [...grouped(short, ({ area }) => area)].map(([area, mine]) => (
                  <Section key={area} title={areas.find(({ id }) => id === area)?.name ?? area}>
                    <Panel className="divide-y">
                      {mine.map((test) => (
                        <div key={test.id} className="grid gap-0.5 px-4 py-2.5">
                          <h3 className="font-medium [overflow-wrap:anywhere]">{test.title}</h3>
                          <p className="max-w-3xl text-muted-foreground">
                            {test.checks.join(". ")}.<Needs test={test} />
                          </p>
                        </div>
                      ))}
                    </Panel>
                  </Section>
                ))
              )}
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}

const Needs = ({ test: { needs } }: { test: Test }) =>
  needs.length > 0 && ` It needs ${listOf(needs)}.`;

function Long({ test }: { test: Test }) {
  const { title, checks, talk } = test;
  if (!talk) return null;
  const { person, knows, topics, judged } = talk;
  return (
    <div>
      <Fold
        title={<span className="font-medium">{title}</span>}
        aside={
          <span className="max-sm:hidden">
            {count(topics.length, "topic")}, {count(checks.length + judged.length, "requirement")}
          </span>
        }
      >
        <dl className="grid gap-4 px-4 pt-1 pb-5 md:pl-10">
          <Part label="Who the person is told to be">
            <p className="max-w-3xl leading-relaxed">
              {person}
              <Needs test={test} />
            </p>
          </Part>
          <Part label="What they are told to want, one after the other">
            <ol className="grid max-w-3xl list-decimal gap-1.5 pl-5 leading-relaxed">
              {topics.map(({ text, says }, index) => (
                <li key={index}>
                  {text}
                  {says && <span className="block text-muted-foreground">“{says}”</span>}
                </li>
              ))}
            </ol>
          </Part>
          {knows.length > 0 && (
            <Part label="What they only say when the agent asks">
              <Lines lines={knows} />
            </Part>
          )}
          <Part label="What the test looks at by itself">
            <Lines lines={checks} />
          </Part>
          <Part label="What the judge grades">
            <ul className="grid max-w-3xl list-disc gap-1.5 pl-5 leading-relaxed">
              {judged.map(({ text, quality }) => (
                <li key={text}>
                  {text} <span className="text-muted-foreground">({quality.toLowerCase()})</span>
                </li>
              ))}
            </ul>
          </Part>
        </dl>
      </Fold>
    </div>
  );
}

const Part = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid gap-1">
    <dt className="text-muted-foreground">{label}</dt>
    <dd>{children}</dd>
  </div>
);
const Lines = ({ lines }: { lines: string[] }) => (
  <ul className="grid max-w-3xl list-disc gap-1.5 pl-5 leading-relaxed">
    {lines.map((line) => (
      <li key={line}>{line}</li>
    ))}
  </ul>
);
