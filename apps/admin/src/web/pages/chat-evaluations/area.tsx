import { useParams } from "react-router";
import type { ChatEvaluationDetail, ChatRow } from "@af/admin-api";
import { RangePanel } from "@/components/evaluation-bits";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, Panel, Section } from "@/components/page";
import { Stat, Stats } from "@/components/stat";
import { State } from "@/components/state";
import type { Json } from "@/lib/api";
import { chatTitleOf, rowWord } from "@/lib/chat-evaluations";
import { count, formatNumber, formatShare } from "@/lib/format";
import { to } from "@/lib/links";
import { Card, CARDS, useAreaName, useEvaluation } from "./areas";
import { ToolList } from "./tool-list";
import { TryLinks } from "./try-links";

type Detail = Json<ChatEvaluationDetail>;

/** One part of an evaluation, with a card for each of its test chats. */
export function ChatAreaPage() {
  const { id = "", area = "" } = useParams();
  const query = useEvaluation(id);
  const { nameOf } = useAreaName();
  return (
    <Page
      title={area === "tools" ? "Tools" : nameOf(area)}
      within={query.data && [{ label: chatTitleOf(query.data), to: to.chatEvaluation(id) }]}
    >
      <Loaded query={query} single>
        {(evaluation) =>
          area === "tools" ? (
            <ToolList tools={evaluation.tools} />
          ) : (
            <Area
              evaluation={evaluation}
              rows={evaluation.rows.filter((row) => row.area === area)}
            />
          )
        }
      </Loaded>
    </Page>
  );
}

/** What somebody has to look at comes first. */
const ORDER: ChatRow["state"][] = ["broken", "unsteady", "unknown", "open", "works", "skipped"];

function Area({ evaluation, rows }: { evaluation: Detail; rows: ChatRow[] }) {
  if (!rows.length)
    return (
      <Panel>
        <Nothing>This evaluation has no such test chats.</Nothing>
      </Panel>
    );
  // While it runs they stay where they are, so that none moves away under the mouse.
  const sorted =
    evaluation.state === "running"
      ? rows
      : rows.toSorted((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  return (
    <>
      {rows.some(({ long }) => long) && <LongScore evaluation={evaluation} />}
      <Section
        title={count(rows.length, "test chat")}
        description="Open one to see what was said, what was done and what had to hold."
      >
        <ul className={CARDS}>
          {sorted.map((row) => (
            <ChatCard key={row.id} row={row} />
          ))}
        </ul>
      </Section>
    </>
  );
}

function ChatCard({ row }: { row: ChatRow }) {
  const { title, tries, newly, problem } = row;
  const shown =
    tries.findLast(({ right }) => right === false) ??
    tries.findLast(({ status }) => status !== "queued") ??
    tries[0]!;
  return (
    <Card to={to.chatTrial(shown.id)} title={title}>
      <State word={rowWord(row)} />
      {newly && <p className="font-medium">Worked in the evaluation before</p>}
      {problem && (
        <p className="line-clamp-3 text-muted-foreground [overflow-wrap:anywhere]">{problem}</p>
      )}
      {tries.length > 1 && <TryLinks title={title} tries={tries} />}
    </Card>
  );
}

/** How well the long ones went, all together and by quality. */
function LongScore({ evaluation: { long } }: { evaluation: Detail }) {
  if (!long?.score) return null;
  const { right, met, qualities, unclear } = long.score;
  return (
    <>
      <RangePanel label="Long chats done right" unit="%" score={right}>
        {(low, high) =>
          `A chat is done right when everything in it holds that had to. With other chats like these, it would mostly get between ${low}% and ${high}% right.`
        }
      </RangePanel>
      <Section
        title="What the long chats show"
        description={
          unclear > 0 && (
            <>
              {count(unclear, "grade")} {unclear === 1 ? "waits" : "wait"} for a person and{" "}
              {unclear === 1 ? "does" : "do"} not count yet.
            </>
          )
        }
      >
        <Stats>
          <Stat
            label="All that had to hold"
            value={formatShare(met.count, met.of)}
            hint={`${formatNumber(met.count)} of ${formatNumber(met.of)}`}
          />
          {qualities.map(({ quality, name, count, of }) => (
            <Stat
              key={quality}
              label={name}
              value={of ? formatShare(count, of) : "–"}
              hint={of > 0 && `${formatNumber(count)} of ${formatNumber(of)}`}
            />
          ))}
        </Stats>
      </Section>
    </>
  );
}
