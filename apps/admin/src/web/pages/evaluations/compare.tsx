import { Link } from "react-router";
import type { ComparisonAnswer } from "@af/admin-api";
import { Document, Exports } from "@/components/document";
import { FilterRow } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Actions, Page, Panel } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useApi } from "@/lib/api";
import { comparisonFileOf, comparisonOf } from "@/lib/comparison";
import { useFilters } from "@/lib/filters";
import { count } from "@/lib/format";
import { useVersionNames } from "@/lib/instructions";
import { to } from "@/lib/links";
import { EvaluationSelect } from "./evaluation-select";
import { TargetsButton } from "./targets";

/** Any two evaluations head to head, on the pull requests that both have reviewed. */
export function ComparePage() {
  const { get, set } = useFilters();
  const [of, against] = [get("of"), get("with")];
  const nameOf = useVersionNames();
  const query = useApi<ComparisonAnswer>(
    "/evaluations/comparison",
    { of, with: against },
    { every: 30_000 },
  );
  return (
    <Page title="Compare">
      <Loaded query={query}>
        {({ evaluations, chosen, comparison }) => {
          if (evaluations.length < 2) return <None />;
          if (!nameOf) return null;
          const document = comparison && comparisonOf(comparison, nameOf);
          const others = evaluations.filter(({ id }) => id !== chosen);
          const other =
            comparison && [comparison.base.id, comparison.next.id].find((id) => id !== chosen);
          return (
            <>
              <div className="grid gap-6 print:hidden">
                {document && (
                  <Actions>
                    {comparison.about === "instructions" && (
                      <TargetsButton targets={comparison.targets} />
                    )}
                    <Exports document={document} name={comparisonFileOf(comparison, nameOf)} />
                  </Actions>
                )}
                <FilterRow>
                  <EvaluationSelect
                    label="Compare"
                    value={chosen}
                    options={evaluations}
                    nameOf={nameOf}
                    // Whatever the other one was, it stays, unless it is this one now.
                    onChange={(of) => set({ of, with: against === of ? undefined : against })}
                  />
                  <EvaluationSelect
                    label="with"
                    value={other ?? null}
                    options={others}
                    nameOf={nameOf}
                    about={({ shared }) =>
                      shared ? `${count(shared, "pull request")} in common` : "nothing in common"
                    }
                    onChange={(id) => set({ of: chosen ?? undefined, with: id })}
                  />
                </FilterRow>
              </div>
              {document ? <Document document={document} /> : <NoOther like={chosen} />}
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}

const None = () => (
  <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">There are no two evaluations yet</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        An evaluation tries one model. With another one, such as of another model or after a change
        of the instructions, the two can be compared here.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newEvaluation()}>Start an evaluation</Link>
    </Button>
  </Panel>
);

/** Nothing goes with it by itself. Somebody can choose one all the same. */
const NoOther = ({ like }: { like: string | null }) => (
  <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">No other evaluation goes with this one</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        It takes one with the same judge that has reviewed at least five of the same pull requests.
        Start one like it with another model, or choose one above to see its numbers beside these.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newEvaluation({ like: like ?? undefined })}>Start one like it</Link>
    </Button>
  </Panel>
);
