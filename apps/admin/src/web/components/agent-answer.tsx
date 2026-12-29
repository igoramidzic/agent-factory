import type { Answer, Question } from "@af/admin-api";
import { CopyButton } from "@/components/command-line";
import { Loaded } from "@/components/loaded";
import { Panel } from "@/components/page";
import { useApi } from "@/lib/api";
import { formatDuration, formatNumber } from "@/lib/format";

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
    text: "What is it, and what does its code provide and use?",
  },
  find_references: {
    label: "Where a name is",
    text: "Which repositories have a package, endpoint, topic or table in their code?",
  },
};

/** What a tool of the agent answers, word for word. */
export function AgentAnswer({ question: { tool, ...input } }: { question: Asked }) {
  const query = useApi<Answer>("/index/answer", { tool, ...input });
  return (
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
  );
}
