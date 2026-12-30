import { Link } from "react-router";
import type { GradedFinding, Grading, Listed } from "@af/admin-api";
import { LINK } from "@/components/code";
import { Choice, Paged } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Nothing, Panel, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { Button } from "@/components/ui/button";
import { Written } from "@/components/written";
import { useApi, type Json } from "@/lib/api";
import { shortName } from "@/lib/evaluations";
import { useFilters } from "@/lib/filters";
import { count, formatNumber, formatShare } from "@/lib/format";
import { to } from "@/lib/links";
import { GradedFindingCard } from "./finding";
import { JudgeTable } from "./judges";

/** How far the grades can be trusted, and what a person should look at. */
export function GradingPage() {
  const query = useApi<Grading>("/evaluations/grading", {}, { every: 30_000 });
  return (
    <>
      <Loaded query={query}>
        {(grading) => (
          <>
            <Judges grading={grading} />
            <Findings open={grading.open} />
          </>
        )}
      </Loaded>
    </>
  );
}

function Judges({ grading: { inUse, judges, labelled, people } }: { grading: Json<Grading> }) {
  const judge = judges.find(({ model }) => model === inUse);
  return (
    <Section
      title="How far the judge can be trusted"
      description="A judge compares each finding with the bugs that are known in the pull request. It decides what counts as found and what as a false alarm, so a score is only as good as the judge. It does not know which model wrote a finding."
      actions={
        <Button variant="outline" asChild>
          <Link to={to.newEvaluation({ kind: "judges" })}>Try models as judges</Link>
        </Button>
      }
    >
      <Stats>
        <Stat
          label="Judge in use"
          value={
            <span className="font-mono text-sm font-medium [overflow-wrap:anywhere]">
              {inUse ? shortName(inUse) : "None yet"}
            </span>
          }
          hint={inUse ? "of the newest evaluation" : undefined}
        />
        <Stat
          label="Right ones recognised"
          value={judge ? formatShare(judge.right.count, judge.right.of) : "–"}
          hint={judge ? `${judge.right.count} of ${judge.right.of}` : "not tried yet"}
        />
        <Stat
          label="Wrong ones seen through"
          value={judge ? formatShare(judge.wrong.count, judge.wrong.of) : "–"}
          hint={judge ? `${judge.wrong.count} of ${judge.wrong.of}` : "not tried yet"}
        />
        <Stat
          label="People agreed with it"
          value={people.of ? formatShare(people.count, people.of) : "–"}
          hint={
            people.of
              ? `${people.count} of ${count(people.of, "finding")}`
              : "nobody has graded one yet"
          }
        />
      </Stats>
      {judges.length > 0 ? (
        <JudgeTable judges={judges} inUse={inUse} />
      ) : (
        <Panel>
          <Nothing>
            There are {formatNumber(labelled.of)} findings with a known grade.{" "}
            {formatNumber(labelled.count)} report a planted bug, and the others only sound like it.
            Try models on them to see which one makes a good judge.
          </Nothing>
        </Panel>
      )}
    </Section>
  );
}

const FINDINGS = {
  open: {
    title: "Findings for a person to look at",
    text: "The judge was not sure about these, or says that they are right although nobody planted such a bug. What a person says counts in place of its grade.",
    none: "There is nothing to look at right now.",
  },
  sample: {
    title: "Is the judge right?",
    text: "Chance picked these from what the judge has graded in one evaluation. Say of each whether its grade is right. The report then tells how often people agreed with it.",
    none: "The judge has not graded a finding yet.",
  },
  ruled: {
    title: "Findings that people have graded",
    text: "What a person says counts in place of the judge’s grade.",
    none: "Nobody has graded a finding yet.",
  },
};

function Findings({ open }: { open: number }) {
  const filters = useFilters();
  const { get, skip } = filters;
  const chosen = FINDINGS[get("filter") as keyof typeof FINDINGS] ?? FINDINGS.open;
  const query = useApi<Listed<GradedFinding>>("/evaluations/findings", {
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
          label="Which findings"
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
                    {shortName(row.model)}
                  </Link>
                </GradedFindingCard>
              ))}
            </ul>
          </Paged>
        )}
      </Loaded>
    </Section>
  );
}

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
