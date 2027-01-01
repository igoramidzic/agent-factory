import { Link } from "react-router";
import type { ChatEvaluationList, ChatSummary, Usage } from "@af/admin-api";
import { AttentionIn } from "@/components/attention";
import { Bars } from "@/components/bars";
import { TURNS } from "@/components/chat-bits";
import { TEXT_LINK } from "@/components/code";
import { Fact, Facts } from "@/components/facts";
import { Loaded } from "@/components/loaded";
import { OfArea } from "@/components/of-area";
import { Page, Panel, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { State } from "@/components/state";
import { Ago } from "@/components/time";
import { useApi, type Json } from "@/lib/api";
import { useApp } from "@/lib/app-info";
import { chatTitleOf } from "@/lib/chat-evaluations/names";
import { chatWord, shortWord } from "@/lib/chat-evaluations/words";
import { count, formatNumber, formatShare, formatShort } from "@/lib/format";
import { to } from "@/lib/links";
import { useOverview } from "@/lib/overview";
import { calendar, MONTH, timeOf } from "@/lib/periods";

/** Whether chats answer, and how many people ask. */
export function ChatsOverviewPage() {
  const { query } = useOverview();
  const { evaluator } = useApp();
  return (
    <Page title="Overview" tab="Chats">
      <OfArea area="chats">
        <AttentionIn area="chats" />
        <Loaded query={query}>{({ chats: { data } }) => data && <Numbers chats={data} />}</Loaded>
        <LastWeeks />
      </OfArea>
      {evaluator && <Evaluated />}
    </Page>
  );
}

function Numbers({ chats: { working, waiting, day } }: { chats: Json<ChatSummary> }) {
  return (
    <Stats>
      <Stat
        label="At work now"
        value={formatNumber(working)}
        hint={waiting ? `${formatNumber(waiting)} more wait for a place` : undefined}
        to={to.activity()}
      />
      <Stat label="People in 24 hours" value={formatNumber(day.people)} to={to.usage} />
      <Stat
        label="Answers in 24 hours"
        value={formatShort(day.ended - day.failed)}
        to={to.activity()}
      />
      <Stat
        label="Failed in 24 hours"
        value={formatShort(day.failed)}
        hint={day.failed ? `${formatShare(day.failed, day.ended)} of all` : undefined}
        to={to.chatFailures}
      />
    </Stats>
  );
}

const TIME = timeOf({ get: () => undefined }, MONTH);

function LastWeeks() {
  const { data } = useApi<Usage>("/chats/usage", TIME);
  if (!data?.periods.some((period) => TURNS.some(({ value }) => value(period)))) return null;
  return (
    <Bars
      title="Answers in the last 4 weeks"
      description={
        <Link to={to.usage} className={TEXT_LINK}>
          {count(data.totals.people, "person", "people")} in {count(data.totals.chats, "chat")}
        </Link>
      }
      rows={data.periods}
      parts={TURNS}
      {...calendar(data.unit)}
    />
  );
}

/** What the newest evaluation of the chats came to. */
function Evaluated() {
  const { data } = useApi<ChatEvaluationList>("/chat-evaluations", { skip: 0 }, { every: 30_000 });
  const newest = [...(data?.active.toReversed() ?? []), ...(data?.rows ?? [])].find(
    ({ kind }) => kind === "chats",
  );
  if (!newest) return null;
  const { id, short, long, createdAt } = newest;
  return (
    <Section
      title="Evaluator"
      actions={
        <Link to={to.chatEvaluations()} className={TEXT_LINK}>
          All evaluations
        </Link>
      }
    >
      <Panel className="p-4">
        <Facts>
          <Fact label="Newest evaluation">
            <Link to={to.chatEvaluation(id)} className={TEXT_LINK}>
              {chatTitleOf(newest)}
            </Link>
          </Fact>
          <Fact label="State">
            <State word={chatWord(newest)} />
          </Fact>
          {short && (
            <Fact label="Short chats">
              <State word={shortWord(short)} />
            </Fact>
          )}
          {long?.score && (
            <Fact label="Long chats done right">{Math.round(long.score.right.value)}%</Fact>
          )}
          <Fact label="Started">
            <Ago at={createdAt} />
          </Fact>
        </Facts>
      </Panel>
    </Section>
  );
}
