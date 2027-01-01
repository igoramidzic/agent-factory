import { Link } from "react-router";
import type { ChatGradeRow, ChatGrading } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { LINK } from "@/components/code";
import { GradeList, JudgeSection, type GradeTexts } from "@/components/evaluations/grading";
import { Loaded } from "@/components/loaded";
import { Page } from "@/components/page";
import { useApi, type Json } from "@/lib/api";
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
            <GradeList<ChatGradeRow>
              path="/chat-evaluations/grades"
              label="Which grades"
              texts={GRADES}
              open={grading.open}
            >
              {(row) => (
                <GradeCard key={row.id} grade={row} guide={row.guide} asked>
                  <Link to={to.chatTrial(row.trial)} className={LINK}>
                    {row.title}
                  </Link>
                  {row.model && `, with ${modelName(row.model)}`}
                </GradeCard>
              )}
            </GradeList>
          </>
        )}
      </Loaded>
    </Page>
  );
}

function Judges({ grading: { inUse, judges, people } }: { grading: Json<ChatGrading> }) {
  const judge = judges.find(({ model, current }) => current && model === inUse);
  return (
    <JudgeSection
      inUse={inUse}
      begin={to.newChatEvaluation({ kind: "judges" })}
      shares={[
        { label: "Pairs right", share: judge?.result.pairs, none: "not tried yet" },
        {
          label: "People agreed that it holds",
          share: people.met,
          none: "nobody has checked one yet",
        },
        {
          label: "People agreed that it does not",
          share: people.missed,
          none: "nobody has checked one yet",
        },
      ]}
      none="No model was tried as a judge yet. There are chats whose grade is known to try one on."
    >
      {judges.length > 0 && <ChatJudgeTable judges={judges} inUse={inUse} />}
    </JudgeSection>
  );
}

const GRADES: GradeTexts = {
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
    none: "Nobody has graded a chat yet.",
  },
};
