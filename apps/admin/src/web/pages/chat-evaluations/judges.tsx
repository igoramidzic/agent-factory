import type { ChatJudge, ChatJudgeResult } from "@af/admin-api";
import { Model } from "@/components/chat-bits";
import { ShareOf } from "@/components/evaluations/numbers";
import { Panel, Section } from "@/components/page";
import { Explained } from "@/components/state";
import { Body, Cell, Column, Head, NUMBER, Row, Table } from "@/components/table";
import { Ago } from "@/components/time";
import type { Json } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { TryLinks } from "./try-links";

/** How often each judge was right about chats whose grade is known. */
export function ChatJudgeTable({
  judges,
  inUse,
}: {
  judges: Json<ChatJudge>[];
  inUse: string | null;
}) {
  return (
    <Panel>
      <Table>
        <Head>
          <Row>
            <Column>Judge</Column>
            <Column>
              <Explained text="Two chats that only differ in what the requirement is about. A judge that always says the same gets none of them right.">
                Pairs right
              </Explained>
            </Column>
            <Column className="max-md:hidden">
              <Explained text="Chats in which the requirement holds. Those that the judge misses make every model look worse.">
                Good ones recognised
              </Explained>
            </Column>
            <Column className="max-md:hidden">
              <Explained text="Chats in which it does not hold. Those that the judge lets through make a careless model look good.">
                Bad ones seen through
              </Explained>
            </Column>
            <Column className={cn(NUMBER, "max-lg:hidden")}>
              <Explained text="Of both kinds. In an evaluation, a person has to look at these.">
                Not sure
              </Explained>
            </Column>
            <Column className="max-sm:hidden">Tried</Column>
          </Row>
        </Head>
        <Body>
          {judges.map(({ model, roles, current, triedAt, result }) => (
            <Row key={`${model} ${roles}`}>
              <Cell className="min-w-40">
                <Model model={model} among={judges.map(({ model }) => model)} />
                {current && model === inUse && <p className="text-muted-foreground">in use</p>}
                {!current && <p className="text-warning">had different instructions</p>}
              </Cell>
              <Cell>
                <ShareOf share={result.pairs} />
              </Cell>
              <Cell className="max-md:hidden">
                <ShareOf share={result.good} />
              </Cell>
              <Cell className="max-md:hidden">
                <ShareOf share={result.bad} />
              </Cell>
              <Cell className={cn(NUMBER, "max-lg:hidden")}>{formatNumber(result.unclear)}</Cell>
              <Cell className="text-muted-foreground max-sm:hidden">
                <Ago at={triedAt} />
              </Cell>
            </Row>
          ))}
        </Body>
      </Table>
    </Panel>
  );
}

/** What a judge said about each of the graded chats. */
export const JudgedPairs = ({ pairs }: { pairs: ChatJudgeResult["rows"] }) => (
  <Section
    title="Every pair"
    description="The two chats of a pair only differ in what the requirement is about. Each mark leads to what the judge said."
  >
    <Panel>
      <Table>
        <Head>
          <Row>
            <Column>Requirement</Column>
            <Column>It holds</Column>
            <Column>It does not</Column>
          </Row>
        </Head>
        <Body>
          {pairs.map(({ id, title, requirement, good, bad }) => (
            <Row key={id}>
              <Cell className="min-w-44">
                <span className="font-medium">{title}</span>
                {requirement && <p className="max-w-2xl text-muted-foreground">{requirement}</p>}
              </Cell>
              <Cell>
                <TryLinks title={`${title}, where it holds`} tries={triesOf(good, "met")} />
              </Cell>
              <Cell>
                <TryLinks title={`${title}, where it does not`} tries={triesOf(bad, "missed")} />
              </Cell>
            </Row>
          ))}
        </Body>
      </Table>
    </Panel>
  </Section>
);

/** What it should have said is known, so each is right or wrong. A judge may also say that it is not sure. */
const triesOf = (tries: ChatJudgeResult["rows"][number]["good"], expected: "met" | "missed") =>
  tries.map(({ id, status, verdict }) => ({
    id,
    status,
    reason: null,
    right: verdict && (verdict === expected || verdict === "unclear"),
    unclear: verdict === "unclear" ? 1 : 0,
  }));
