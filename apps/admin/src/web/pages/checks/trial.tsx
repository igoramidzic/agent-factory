import { CircleCheckIcon, OctagonXIcon } from "lucide-react";
import { useParams } from "react-router";
import type { CheckTrial } from "@af/admin-api";
import { Model } from "@/components/chat-bits";
import { Fact, Facts } from "@/components/facts";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import { State } from "@/components/state";
import { Ago } from "@/components/time";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { OBSTACLES, tryWord } from "@/lib/checks";
import { count, formatDuration, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { ABOVE } from "./frame";
import { TryLinks } from "./try-links";

type Detail = Json<CheckTrial>;

export function CheckTrialPage() {
  const { id = "" } = useParams();
  const query = useApi<CheckTrial>(
    `/checks/trials/${id}`,
    {},
    {
      every: (last) => (last?.status === "queued" || last?.status === "running" ? LIVE_MS : false),
      keep: false,
    },
  );
  return (
    <Page title={query.data?.test.title ?? "A test chat"}>
      <Loaded query={query} above={ABOVE}>
        {(trial) => <Trial trial={trial} />}
      </Loaded>
    </Page>
  );
}

function Trial({ trial }: { trial: Detail }) {
  const { id, run, test, model, status, reason, result, checks, errors, evidence } = trial;
  const { startedAt, seconds, tokens, siblings } = trial;
  return (
    <>
      <PageHeader
        above={{ label: run.name || "Its run", to: to.checkRun(run.id) }}
        title={test.title}
        description={<Model model={model} />}
      />
      <Panel className="p-4">
        <Facts>
          <Fact label="Result">
            <State word={tryWord(trial)} />
          </Fact>
          <Fact label="Tries">
            <TryLinks title={test.title} tries={siblings} current={id} />
          </Fact>
          {startedAt && (
            <Fact label="Started">
              <Ago at={startedAt} />
            </Fact>
          )}
          {seconds !== null && <Fact label="Time">{formatDuration(1000 * seconds)}</Fact>}
          {tokens > 0 && <Fact label="Tokens">{formatNumber(tokens)}</Fact>}
        </Facts>
        {status === "failed" && reason && <p className="mt-4 max-w-3xl">{OBSTACLES[reason]}</p>}
        {result === "behavior" && (
          <p className="mt-4 max-w-3xl text-muted-foreground">
            No tool broke, but the agent did something else than it had to. That can come from the
            model, or from what the app tells it.
          </p>
        )}
      </Panel>
      {errors.length > 0 && (
        <Section title="What broke">
          <Panel className="grid gap-2 border-l-2 border-negative p-4 max-md:[border-inline:0]">
            {errors.map((error) => (
              <Text key={error}>{error}</Text>
            ))}
          </Panel>
        </Section>
      )}
      {checks.length > 0 && (
        <Section title="What had to hold">
          <Panel>
            <ul className="divide-y">
              {checks.map(({ text, problem, strict }) => (
                <li key={text} className="grid gap-1 px-4 py-2.5">
                  <State
                    word={
                      problem === null
                        ? { label: "Holds", icon: CircleCheckIcon, tone: "good" }
                        : { label: "Does not hold", icon: OctagonXIcon, tone: "bad" }
                    }
                  >
                    <span className="sr-only">
                      {problem === null ? "Holds: " : "Does not hold: "}
                    </span>
                    {text}
                    {strict && <span className="text-muted-foreground">, each time</span>}
                  </State>
                  {problem !== null && (
                    <p className="max-w-3xl pl-5.5 text-muted-foreground [overflow-wrap:anywhere]">
                      {problem}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}
      <Conversation evidence={evidence} over={status === "done"} />
    </>
  );
}

function Conversation({ evidence, over }: { evidence: Detail["evidence"]; over: boolean }) {
  if (!evidence)
    return (
      over && (
        <Panel>
          <Nothing>It broke before there was a conversation.</Nothing>
        </Panel>
      )
    );
  return (
    <Section title="What was said and done">
      <Panel>
        <ol className="divide-y">
          {evidence.turns.map(({ said, answer, seconds }, index) => {
            const calls = evidence.calls.filter(({ turn }) => turn === index + 1);
            return (
              <li key={index} className="grid gap-4 p-4">
                <div className="grid gap-1">
                  <h3 className="font-medium">The person</h3>
                  <Text>{said || "Chose what the app suggested."}</Text>
                </div>
                {calls.length > 0 && <Calls calls={calls} />}
                <div className="grid gap-1">
                  <h3 className="font-medium">
                    The agent{" "}
                    <span className="font-normal text-muted-foreground">
                      after {formatDuration(1000 * seconds)}
                    </span>
                  </h3>
                  <Text>{answer || "Gave no answer."}</Text>
                </div>
              </li>
            );
          })}
        </ol>
      </Panel>
    </Section>
  );
}

type Call = NonNullable<Detail["evidence"]>["calls"][number];

const Calls = ({ calls }: { calls: Call[] }) => (
  <div className="grid gap-1">
    <h3 className="font-medium">{count(calls.length, "call")}</h3>
    <ul className="grid gap-px">
      {calls.map(({ tool, input, output, failed, agent }, index) => (
        <li key={index}>
          <details>
            <summary className="cursor-pointer py-0.5 [overflow-wrap:anywhere] outline-none focus-visible:ring-1 focus-visible:ring-ring">
              <span className="font-mono text-[0.8125rem]">{tool}</span>
              {agent && <span className="text-muted-foreground"> by {agent}</span>}
              {failed && <span className="text-negative"> failed</span>}
            </summary>
            <div className="grid gap-2 border-l-2 py-2 pl-3">
              <Code label="Given">{JSON.stringify(input, null, 2)}</Code>
              <Code label="Answered">{output}</Code>
            </div>
          </details>
        </li>
      ))}
    </ul>
  </div>
);

const Code = ({ label, children }: { label: string; children: string }) => (
  <figure className="grid gap-1">
    <figcaption className="text-muted-foreground">{label}</figcaption>
    <pre className="max-h-80 overflow-auto bg-muted/50 p-3 font-mono text-[0.8125rem] whitespace-pre-wrap [overflow-wrap:anywhere]">
      {children}
    </pre>
  </figure>
);

/** As it was written, with nothing made of its marks. */
const Text = ({ children }: { children: string }) => (
  <p className="max-w-3xl leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
    {children}
  </p>
);
