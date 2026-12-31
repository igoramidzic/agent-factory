import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { ChatTrialDetail } from "@af/admin-api";
import { Panel, Section } from "@/components/page";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { Json } from "@/lib/api";
import { count, formatDuration } from "@/lib/format";

type Evidence = NonNullable<Json<ChatTrialDetail>["evidence"]>;

/** All that was said and done, one message after the other. In a long one, under what it is about. */
export function Conversation({ evidence, topics }: { evidence: Evidence; topics: string[] }) {
  const { turns, calls, givenUp = [] } = evidence;
  return (
    <Section title="What was said and done">
      <Panel>
        <ol className="divide-y">
          {turns.map(({ said, answer, error, seconds, topic }, index) => {
            const mine = calls.filter(({ turn }) => turn === index + 1);
            const begins = topic && topic !== turns[index - 1]?.topic && topics[topic - 1];
            return (
              <li key={index} className="grid grid-cols-[minmax(0,1fr)] gap-4 p-4">
                {begins && (
                  <p className="max-w-3xl border-l-2 pl-3 text-muted-foreground">
                    They were told: {begins}
                    {givenUp.includes(topic) && (
                      <span className="block text-warning">
                        They went on without having got it.
                      </span>
                    )}
                  </p>
                )}
                <div className="grid gap-1">
                  <h3 className="font-medium">The person</h3>
                  <Text>{said || "Chose what the app suggested."}</Text>
                </div>
                {mine.length > 0 && <Calls calls={mine} />}
                <div className="grid gap-1">
                  <h3 className="font-medium">
                    The agent{" "}
                    <span className="font-normal text-muted-foreground">
                      after {formatDuration(1000 * seconds)}
                    </span>
                  </h3>
                  <Text>{answer || "Gave no answer."}</Text>
                  {error && <p className="max-w-3xl text-negative">{error}</p>}
                </div>
              </li>
            );
          })}
        </ol>
      </Panel>
    </Section>
  );
}

const Calls = ({ calls }: { calls: Evidence["calls"] }) => (
  <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
    <h3 className="font-medium">{count(calls.length, "call")}</h3>
    <ul className="grid grid-cols-[minmax(0,1fr)] gap-px">
      {calls.map(({ tool, input, output, failed, agent }, index) => (
        <li key={index}>
          <Opened
            title={
              <>
                <span className="font-mono text-[0.8125rem]">{tool}</span>
                {agent && <span className="text-muted-foreground"> by {agent}</span>}
                {failed && <span className="text-negative"> failed</span>}
              </>
            }
          >
            <Code label="Given">{JSON.stringify(input, null, 2)}</Code>
            <Code label="Answered">{output}</Code>
          </Opened>
        </li>
      ))}
    </ul>
  </div>
);

const Opened = ({ title, children }: { title: ReactNode; children: ReactNode }) => (
  <Collapsible>
    <CollapsibleTrigger className="max-w-full items-start gap-1.5 py-0.5">
      <ChevronRightIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
      />
      <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
    </CollapsibleTrigger>
    <CollapsibleContent>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2 border-l-2 py-2 pl-3">{children}</div>
    </CollapsibleContent>
  </Collapsible>
);

const Code = ({ label, children }: { label: string; children: string }) => (
  <figure className="grid grid-cols-[minmax(0,1fr)] gap-1">
    <figcaption className="text-muted-foreground">{label}</figcaption>
    <pre className="max-h-80 overflow-auto bg-muted/50 p-3 font-mono text-[0.8125rem] whitespace-pre-wrap [overflow-wrap:anywhere]">
      {children}
    </pre>
  </figure>
);

/** As it was written, with nothing made of its marks. */
export const Text = ({ children }: { children: string }) => (
  <p className="max-w-3xl leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
    {children}
  </p>
);

interface Left {
  title: string;
  parts: { label: string; text: string }[];
}

/** What the chat left behind, which tells whether what the agent says about its work is so. */
function leftBy(evidence: Evidence): Left[] {
  const file = ({ path, text }: { path: string; text: string | null }) => ({
    label: path,
    text: text ?? "It is gone.",
  });
  const { draft, pushed, requests, replies, issues, changedIssues } = evidence;
  return [
    ...pushed.map(({ repository, branch, files }) => ({
      title: `Branch ${branch} of ${repository}`,
      parts: files.map(file),
    })),
    ...(draft.length
      ? [{ title: "Changes that are not pushed, or were before", parts: draft.map(file) }]
      : []),
    ...requests
      .filter(({ opened }) => opened)
      .map(({ repository, number, title, description, source, target }) => ({
        title: `Merge request ${repository}!${number}`,
        parts: [
          {
            label: `From ${source} into ${target}`,
            text: [title, description].join("\n\n").trim(),
          },
        ],
      })),
    ...replies.map(({ repository, number, body }) => ({
      title: `Reply on ${repository}!${number}`,
      parts: [{ label: "It says", text: body }],
    })),
    ...issues
      .filter(({ key }) => changedIssues.includes(key))
      .map(({ key, summary, description, status, assignee, comments }) => ({
        title: `Issue ${key}`,
        parts: [
          {
            label: [status, assignee ? `assigned to ${assignee}` : "assigned to nobody"].join(", "),
            text: [summary, description].join("\n\n").trim(),
          },
          ...comments.map((text) => ({ label: "Comment", text })),
        ],
      })),
    ...evidence.memories.map((text) => ({ title: "Memory", parts: [{ label: "It says", text }] })),
    ...evidence.skills.map(({ name, description, instructions }) => ({
      title: `Skill ${name}`,
      parts: [{ label: description, text: instructions }],
    })),
    ...evidence.documents.map(({ name, text }) => ({
      title: `Document ${name}`,
      parts: [{ label: "It says", text }],
    })),
  ];
}

export function Afterwards({ evidence }: { evidence: Evidence }) {
  const left = leftBy(evidence);
  if (!left.length) return null;
  return (
    <Section title="What was there afterwards">
      <Panel>
        <ul className="divide-y">
          {left.map(({ title, parts }, index) => (
            <li key={index} className="px-4 py-2">
              <Opened title={title}>
                {parts.map(({ label, text }, index) => (
                  <Code key={index} label={label}>
                    {text}
                  </Code>
                ))}
              </Opened>
            </li>
          ))}
        </ul>
      </Panel>
    </Section>
  );
}
