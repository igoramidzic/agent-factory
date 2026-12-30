import type { ReactNode } from "react";
import type { CheckRunDetail } from "@af/admin-api";
import { Panel, Section } from "@/components/page";
import { State } from "@/components/state";
import type { Json } from "@/lib/api";
import { TOOL_WORDS } from "@/lib/checks";
import { grouped } from "@/lib/experiments";
import { count, formatNumber } from "@/lib/format";

type Tool = Json<CheckRunDetail>["tools"][number];

const sentenceOf = ({ state, calls, failed, note }: Tool): string =>
  state === "works"
    ? `${count(calls, "call")}${failed ? `, ${formatNumber(failed)} of them failed` : ""}`
    : `${TOOL_WORDS[state].label}${note && state === "unused" ? `. ${note}` : ""}`;

/** Which tools of the agent answered in this run, and which of them no test chat reached. */
export function ToolList({ tools }: { tools: Tool[] }) {
  const mine = tools.filter(({ state }) => state !== "left");
  const reached = mine.filter(({ state }) => state === "works").length;
  const left = tools.filter(({ state }) => state === "left");
  const [elsewhere, never] = [left.filter(({ note }) => !note), left.filter(({ note }) => note)];
  return (
    <Section
      title="Tools"
      description={`${reached} of the ${count(mine.length, "tool")} that the agent was to use answered.`}
    >
      <Panel>
        <dl className="divide-y">
          {[...grouped(mine, ({ group }) => group)].map(([group, some]) => (
            <Group key={group} name={group}>
              <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
                {some.map((tool) => (
                  <li key={tool.tool} className="min-w-0">
                    <State word={TOOL_WORDS[tool.state]}>
                      <Name tool={tool} />
                      <span className="block text-muted-foreground">{sentenceOf(tool)}</span>
                    </State>
                  </li>
                ))}
              </ul>
            </Group>
          ))}
          {elsewhere.length > 0 && (
            <Group name="Not part of this run">
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                {elsewhere.map((tool) => (
                  <li key={tool.tool}>
                    <Name tool={tool} />
                  </li>
                ))}
              </ul>
            </Group>
          )}
          {never.length > 0 && (
            <Group name="No test chat asks for it">
              <ul className="grid gap-1">
                {never.map((tool) => (
                  <li key={tool.tool}>
                    <Name tool={tool} /> <span className="text-muted-foreground">{tool.note}</span>
                  </li>
                ))}
              </ul>
            </Group>
          )}
        </dl>
      </Panel>
    </Section>
  );
}

const Group = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="grid gap-x-6 gap-y-2 px-4 py-3 md:grid-cols-[12rem_1fr]">
    <dt className="text-muted-foreground">{name}</dt>
    <dd>{children}</dd>
  </div>
);

const Name = ({ tool: { tool } }: { tool: Tool }) => (
  <span className="font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{tool}</span>
);
