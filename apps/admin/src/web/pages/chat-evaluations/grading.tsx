import { Link } from "react-router";
import type { ChatGradeRow, ChatGrading, Listed } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { LINK } from "@/components/code";
import { Choice, Paged } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, Panel, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { Button } from "@/components/ui/button";
import { useApi, type Json } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { formatNumber, formatShare } from "@/lib/format";
import { to } from "@/lib/links";
import { GradeCard } from "./grade";
import { ChatJudgeTable } from "./judges";

/** How far the grades of the long chats can be trusted, and what a person should look at. */
export function ChatGradingPage() {
  const query = useApi<ChatGrading>("/chat-evaluations/grading", {}, { every: 30_000 });
  return (
    <Page title="Grading" tab="Grading of the chats">
      <Loaded query={query}>
        {(grading) => (
          <>
            <Judges grading={grading} />
            <Grades open={grading.open} />
          </>
        )}
      </Loaded>
    </Page>
  );
}

const ofText = ({ count, of }: { count: number; of: number }) =>
  `${formatNumber(count)} of ${formatNumber(of)}`;

function Judges({ grading: { inUse, judges, people } }: { grading: Json<ChatGrading> }) {
  const pairs = judges.find(({ model, current }) => current && model === inUse)?.result.pairs;
  return (
    <Section
      title="How far the judge can be trusted"
      actions={
        <Button variant="outline" asChild>
          <Link to={to.newChatEvaluation({ kind: "judges" })}>Try a model as a judge</Link>
        </Button>
      }
    >
      <Stats>
        <Stat
          label="Judge in use"
          value={
            <span className="font-mono text-sm font-medium [overflow-wrap:anywhere]">
              {inUse ? modelName(inUse) : "None yet"}
            </span>
          }
          hint={inUse ? "of the newest evaluation" : undefined}
        />
        <Stat
          label="Pairs right"
          value={pairs ? formatShare(pairs.count, pairs.of) : "–"}
          hint={pairs ? ofText(pairs) : "not tried yet"}
        />
        <Stat
          label="People agreed that it holds"
          value={people.met.of ? formatShare(people.met.count, people.met.of) : "–"}
          hint={people.met.of ? ofText(people.met) : "nobody has checked one yet"}
        />
        <Stat
          label="People agreed that it does not"
          value={people.missed.of ? formatShare(people.missed.count, people.missed.of) : "–"}
          hint={people.missed.of ? ofText(people.missed) : "nobody has checked one yet"}
        />
      </Stats>
      {judges.length > 0 ? (
        <ChatJudgeTable judges={judges} inUse={inUse} />
      ) : (
        <Panel>
          <Nothing>
            No model was tried as a judge yet. There are chats whose grade is known to try one on.
          </Nothing>
        </Panel>
      )}
    </Section>
  );
}

const GRADES = {
  open: {
    title: "Grades for a person to decide",
    text: "The judge was not sure about these. What you say counts in place of its grade.",
    none: "There is nothing to look at right now.",
  },
  sample: {
    title: "Is the judge right?",
    text: "Picked at random from one evaluation, half of them where it says that something does not hold. The report says how often people agreed with the judge.",
    none: "The judge has not graded a chat yet.",
  },
  ruled: {
    title: "Grades that people have given",
    text: undefined,
    none: "Nobody has graded a chat yet.",
  },
};

function Grades({ open }: { open: number }) {
  const filters = useFilters();
  const { get, skip } = filters;
  const chosen = GRADES[get("filter") as keyof typeof GRADES] ?? GRADES.open;
  const query = useApi<Listed<ChatGradeRow>>("/chat-evaluations/grades", {
    filter: get("filter"),
    evaluation: get("evaluation"),
    skip,
  });
  return (
    <Section
      title={chosen.title}
      description={chosen.text}
      actions={
        <Choice
          filters={filters}
          name="filter"
          label="Which grades"
          options={[
            { value: "open", label: "To look at", count: open },
            { value: "sample", label: "Random sample" },
            { value: "ruled", label: "Graded by people" },
          ]}
        />
      }
    >
      <Loaded query={query}>
        {({ total, rows }) => (
          <Paged
            filters={filters}
            total={total}
            shown={rows.length}
            none={<Nothing>{chosen.none}</Nothing>}
          >
            <ul className="divide-y">
              {rows.map((row) => (
                <GradeCard key={row.id} grade={row} guide={row.guide} asked>
                  <Link to={to.chatTrial(row.trial)} className={LINK}>
                    {row.title}
                  </Link>
                  {row.model && `, with ${modelName(row.model)}`}
                </GradeCard>
              ))}
            </ul>
          </Paged>
        )}
      </Loaded>
    </Section>
  );
}
