import { useState } from "react";
import type { Answer, Question } from "../../server/codebase-index/answers";
import { CopyButton } from "@/components/command-line";
import { Loaded } from "@/components/loaded";
import { Panel } from "@/components/page";
import { useApi } from "@/lib/api";
import { formatDuration, formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { Link } from "react-router";

/** The input of a question, as the agent gives it. */
export type Asked = {
  [T in Question["tool"]]: { tool: T } & Partial<Record<string, string>>;
}[Question["tool"]];

export const TOOLS: Record<Question["tool"], { label: string; text: string }> = {
  search_codebase_index: {
    label: "Search",
    text: "Which repositories have to do with these words?",
  },
  describe_repository: {
    label: "Describe a repository",
    text: "What is it, what does it provide and use, and with whom does it share that?",
  },
  find_dependents: {
    label: "Who depends on it",
    text: "What does a change of a repository reach?",
  },
  find_references: {
    label: "Where a name is used",
    text: "Who provides a package, endpoint, topic or table, and who uses it?",
  },
};

/** What a tool of the agent answers, word for word. */
export function AgentAnswer({ question, others = [] }: { question: Asked; others?: Asked[] }) {
  const [chosen, setChosen] = useState(question.tool);
  const all = [question, ...others];
  const asked = others.length ? (all.find(({ tool }) => tool === chosen) ?? question) : question;
  const { tool, ...input } = asked;
  const query = useApi<Answer>("/index/answer", { tool, ...input });
  return (
    <>
      {others.length > 0 && (
        <>
          <p className="max-w-3xl text-muted-foreground">
            The exact text that the agent of a chat reads when it asks for this repository. A chat
            leaves out repositories that its user may not see. Ask something else on the page{" "}
            <Link to={to.answers()} className="text-foreground underline underline-offset-4">
              What a chat gets
            </Link>
            .
          </p>
          <div role="group" aria-label="Question" className="flex w-fit flex-wrap bg-muted p-[3px]">
            {all.map(({ tool }) => (
              <button
                key={tool}
                type="button"
                aria-pressed={tool === asked.tool}
                onClick={() => setChosen(tool)}
                className="h-6.5 px-2.5 font-medium text-foreground/60 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground dark:aria-pressed:bg-input/60"
              >
                {TOOLS[tool].label}
              </button>
            ))}
          </div>
        </>
      )}
      <Loaded query={query}>
        {({ text, milliseconds }) => (
          <Panel>
            <div className="flex items-center justify-between gap-4 border-b py-1.5 pr-2 pl-4 text-muted-foreground">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-mono text-[0.8125rem] text-foreground">
                  {tool}({JSON.stringify(input)})
                </span>{" "}
                <span className="whitespace-nowrap">
                  · {formatNumber(text.length)} characters · {formatDuration(milliseconds)}
                </span>
              </span>
              <CopyButton text={text} label="Copy the answer" />
            </div>
            <pre className="overflow-x-auto p-4 font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
              {text}
            </pre>
          </Panel>
        )}
      </Loaded>
    </>
  );
}
