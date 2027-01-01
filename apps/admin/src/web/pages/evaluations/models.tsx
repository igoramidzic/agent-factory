import { Link } from "react-router";
import type { Standing } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { Setting } from "@/components/evaluation-bits";
import { Loaded } from "@/components/loaded";
import { Page, Panel, Section } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useApi, type Json } from "@/lib/api";
import { count } from "@/lib/format";
import { to } from "@/lib/links";
import { standingOf } from "@/lib/review-evaluations/results";
import { ChangeSize } from "./change-size";
import { FoundBy } from "./found-by";
import { Ranking } from "./ranking";
import { ReviewTimes } from "./review-times";
import { TokensAndScore } from "./tokens-and-score";
import { Trend } from "./trend";

/** All evaluations together: how the models stand, and how that changed. */
export function ModelsPage() {
  const query = useApi<Standing>("/evaluations/models", {}, { every: 30_000 });
  return (
    <Page title="Models">
      <Loaded query={query}>{(standing) => <Models standing={standing} />}</Loaded>
    </Page>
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
            Once an evaluation has results, the models stand here side by side.
          </p>
        </div>
        <Button asChild>
          <Link to={to.newEvaluation()}>Start an evaluation</Link>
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
            judge && `Graded by ${modelName(judge)}.`,
            older &&
              `${count(older, "older review")} ${older === 1 ? "is" : "are"} left out, because the tests, the judge or the instructions changed since.`,
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <Ranking results={ranked} inUse={inUse} cases={cases} />
        </Section>
      )}
      <ChangeSize results={results} inUse={inUse} />
      <TokensAndScore results={ranked} />
      <ReviewTimes results={results} inUse={inUse} />
      {past.length > 0 && <Trend past={past} inUse={inUse} />}
      {ranked.length > 0 && <FoundBy results={ranked} />}
    </>
  );
}
