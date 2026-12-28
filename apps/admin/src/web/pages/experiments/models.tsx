import { Link } from "react-router";
import type { Standing } from "@af/admin-api";
import { Setting } from "@/components/experiment-bits";
import { Loaded } from "@/components/loaded";
import { Panel, Section } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useApi, type Json } from "@/lib/api";
import { shortName, standingOf } from "@/lib/experiments";
import { count } from "@/lib/format";
import { to } from "@/lib/links";
import { ChangeSize } from "./change-size";
import { FoundBy } from "./found-by";
import { Frame } from "./frame";
import { Ranking } from "./ranking";
import { TokensAndScore } from "./tokens-and-score";
import { Trend } from "./trend";

/** All experiments together: how the models stand, and how that changed. */
export function ModelsPage() {
  const query = useApi<Standing>("/experiments/models", {}, { every: 30_000 });
  return (
    <Frame tab="models" title="Models">
      <Loaded query={query}>{(standing) => <Models standing={standing} />}</Loaded>
    </Frame>
  );
}

function Models({ standing }: { standing: Json<Standing> }) {
  const { inUse, judge, results, cases, older, past } = standing;
  const ranked = results.filter(({ reviews }) => reviews);
  if (!results.length)
    return (
      <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
        <div className="grid gap-1">
          <h2 className="text-sm font-medium">No model was tried yet</h2>
          <p className="max-w-3xl leading-relaxed text-muted-foreground">
            Once an experiment has its first results, the models stand here side by side: how much
            they find, how often they are wrong, what they use, and how that changes over time.
          </p>
        </div>
        <Button asChild>
          <Link to={to.newExperiment()}>Start an experiment</Link>
        </Button>
      </Panel>
    );
  return (
    <>
      <Panel className="grid gap-1.5 p-4">
        <p className="max-w-3xl text-sm">{standingOf({ inUse, results: ranked })}</p>
        <p className="max-w-3xl leading-relaxed text-muted-foreground">
          <Setting>AF_AUTO_REVIEW_MODEL</Setting> sets the model, and{" "}
          <Setting>AF_MODEL_EFFORT</Setting> its effort, which the chats use too.
        </p>
      </Panel>
      {ranked.length > 0 && (
        <Section
          title="How they compare"
          description={[
            `All reviews of all experiments that can be compared${judge ? `, graded by ${shortName(judge)}` : ""}.`,
            older &&
              `${count(older, "older one")} ${older === 1 ? "is" : "are"} left out, because the pull request, the judge or what the reviewer is told has changed since.`,
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <Ranking results={ranked} inUse={inUse} cases={cases} />
        </Section>
      )}
      <ChangeSize results={results} inUse={inUse} />
      <TokensAndScore results={ranked} />
      {past.length > 0 && <Trend past={past} inUse={inUse} />}
      {ranked.length > 0 && <FoundBy results={ranked} />}
    </>
  );
}
