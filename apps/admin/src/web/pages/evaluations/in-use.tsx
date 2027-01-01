import { Link } from "react-router";
import type { Setup } from "@af/admin-api";
import { TEXT_LINK } from "@/components/code";
import { ContenderName, InstructionsLink } from "@/components/evaluation-bits";
import { Fact, Facts } from "@/components/facts";
import { Panel, Section } from "@/components/page";
import { State } from "@/components/state";
import { useApi } from "@/lib/api";
import { count } from "@/lib/format";
import { to } from "@/lib/links";
import { UNTRIED } from "@/lib/review-evaluations/words";

/** What reviews real requests now, and whether an evaluation has tried just that. */
export function InUse() {
  const { data, isPending } = useApi<Setup>("/evaluations/setup");
  // It takes a moment to ask auto review. What is below must not move when the answer comes.
  if (isPending)
    return (
      <Section title="What auto review uses now">
        <Panel className="min-h-20">{null}</Panel>
      </Section>
    );
  if (!data?.instructions || !data.inUse) return null;
  const { inUse, instructions } = data;
  const { version, evaluations } = instructions;
  return (
    <Section title="What auto review uses now">
      <Panel className="min-h-20 p-4">
        <Facts>
          <Fact label="Model">
            <ContenderName contender={inUse} />
          </Fact>
          <Fact label="Instructions">
            <InstructionsLink version={version} exact />
          </Fact>
          <Fact label="Evaluations of these instructions">
            {evaluations ? (
              <Link to={to.instructionsVersion(version)} className={TEXT_LINK}>
                {count(evaluations, "evaluation")}
              </Link>
            ) : (
              <State word={UNTRIED} />
            )}
          </Fact>
        </Facts>
      </Panel>
    </Section>
  );
}
