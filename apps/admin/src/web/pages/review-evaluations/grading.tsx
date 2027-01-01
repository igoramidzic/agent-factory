import { Link } from "react-router";
import type { GradedFinding, Grading } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { LINK } from "@/components/code";
import { GradeList, JudgeSection, type GradeTexts } from "@/components/evaluations/grading";
import { Loaded } from "@/components/loaded";
import { Page } from "@/components/page";
import { Written } from "@/components/written";
import { useApi, type Json } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { GradedFindingCard } from "./finding";
import { JudgeTable } from "./judges";

/** How far the grades can be trusted, and what a person should look at. */
export function GradingPage() {
  const query = useApi<Grading>("/evaluations/grading", {}, { every: 30_000 });
  return (
    <Page title="Grading">
      <Loaded query={query}>
        {(grading) => (
          <>
            <Judges grading={grading} />
            <GradeList<GradedFinding>
              path="/evaluations/findings"
              label="Which findings"
              texts={FINDINGS}
              open={grading.open}
            >
              {(row) => (
                <GradedFindingCard
                  key={row.id}
                  finding={findingOf(row)}
                  planted={row.planted}
                  asked
                >
                  {" "}
                  in{" "}
                  <Link to={to.test(row.caseId)} className={LINK}>
                    <Written>{row.caseId}</Written>
                  </Link>
                  , said by{" "}
                  <Link to={to.trial(row.trial)} className={LINK}>
                    {modelName(row.model)}
                  </Link>
                </GradedFindingCard>
              )}
            </GradeList>
          </>
        )}
      </Loaded>
    </Page>
  );
}

function Judges({ grading: { inUse, judges, labelled, people } }: { grading: Json<Grading> }) {
  const judge = judges.find(({ model }) => model === inUse);
  return (
    <JudgeSection
      inUse={inUse}
      begin={to.newEvaluation({ kind: "judges" })}
      shares={[
        { label: "Right ones recognised", share: judge?.right, none: "not tried yet" },
        { label: "Wrong ones seen through", share: judge?.wrong, none: "not tried yet" },
        {
          label: "People agreed with it",
          share: people,
          unit: "finding",
          none: "nobody has graded one yet",
        },
      ]}
      none={`No model was tried as a judge yet. There are ${formatNumber(labelled.of)} findings with a known grade to try one on.`}
    >
      {judges.length > 0 && <JudgeTable judges={judges} inUse={inUse} />}
    </JudgeSection>
  );
}

const FINDINGS: GradeTexts = {
  open: {
    title: "Findings for a person to look at",
    text: "The judge was not sure about these. What you say counts in place of its grade.",
    none: "There is nothing to look at right now.",
  },
  sample: {
    title: "Is the judge right?",
    text: "Picked at random from one evaluation. The report says how often people agreed with the judge.",
    none: "The judge has not graded a finding yet.",
  },
  ruled: {
    title: "Findings that people have graded",
    none: "Nobody has graded a finding yet.",
  },
};

/** As the card of a finding wants it. */
function findingOf(row: Json<GradedFinding>) {
  const { ruling, ruledBugs, ruledBy, ruledAt, ruledBecause, verdict, bugs, because } = row;
  return {
    ...row,
    severity: null,
    fix: null,
    known: null,
    verdict: ruling ?? verdict,
    bugs: ruling ? ruledBugs : bugs,
    judged: { verdict, bugs, because },
    ruling: ruling && { by: ruledBy, at: ruledAt!, because: ruledBecause },
  };
}
