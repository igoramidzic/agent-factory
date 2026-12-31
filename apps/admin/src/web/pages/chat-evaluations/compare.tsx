import { Link } from "react-router";
import type { ChatComparisonAnswer } from "@af/admin-api";
import { Document, Exports } from "@/components/document";
import { FilterRow } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Actions, Page, Panel } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useApi } from "@/lib/api";
import { chatComparisonFileOf, chatComparisonOf } from "@/lib/chat-comparison";
import { useFilters } from "@/lib/filters";
import { count } from "@/lib/format";
import { to } from "@/lib/links";
import { ChatSelect } from "./chat-select";

/** Any two evaluations of the chats head to head, on the test chats that both have held. */
export function ChatComparePage() {
  const { get, set } = useFilters();
  const [of, against] = [get("of"), get("with")];
  const query = useApi<ChatComparisonAnswer>(
    "/chat-evaluations/comparison",
    { of, with: against },
    { every: 30_000 },
  );
  return (
    <Page title="Compare" tab="Compare chats">
      <Loaded query={query}>
        {({ evaluations, chosen, comparison }) => {
          if (evaluations.length < 2) return <None />;
          const document = comparison && chatComparisonOf(comparison);
          const other =
            comparison && [comparison.base.id, comparison.next.id].find((id) => id !== chosen);
          return (
            <>
              <div className="grid gap-6 print:hidden">
                {document && (
                  <Actions>
                    <Exports document={document} name={chatComparisonFileOf(comparison)} />
                  </Actions>
                )}
                <FilterRow>
                  <ChatSelect
                    label="Compare"
                    value={chosen}
                    options={evaluations}
                    // Whatever the other one was, it stays, unless it is this one now.
                    onChange={(of) => set({ of, with: against === of ? undefined : against })}
                  />
                  <ChatSelect
                    label="with"
                    value={other ?? null}
                    options={evaluations.filter(({ id }) => id !== chosen)}
                    about={({ shared }) =>
                      shared ? `${count(shared, "chat")} in common` : "nothing in common"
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
      <h2 className="text-sm font-medium">You need two evaluations to compare</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        Here you can compare two evaluations, for example of two models, or from before and after a
        change to the app.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newChatEvaluation()}>Start an evaluation</Link>
    </Button>
  </Panel>
);

/** Nothing goes with it by itself. Somebody can choose one all the same. */
const NoOther = ({ like }: { like: string | null }) => (
  <Panel className="grid justify-items-start gap-4 p-4 md:p-6">
    <div className="grid gap-1">
      <h2 className="text-sm font-medium">Nothing to compare this one with yet</h2>
      <p className="max-w-3xl leading-relaxed text-muted-foreground">
        A fair comparison needs another evaluation with at least five of the same test chats and the
        same models for the person and the judge. Start one like it with another model, or choose
        any evaluation above to see the numbers side by side.
      </p>
    </div>
    <Button asChild>
      <Link to={to.newChatEvaluation({ like: like ?? undefined })}>Start one like it</Link>
    </Button>
  </Panel>
);
