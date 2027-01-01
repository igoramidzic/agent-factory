import { Link } from "react-router";
import type { InstructionsFor, InstructionsVersion } from "@af/admin-api";
import { LINK } from "@/components/code";
import { Choice, FilterRow, optionsOf } from "@/components/filters";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, Panel } from "@/components/page";
import { State } from "@/components/state";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import { useApi, type Json } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { formatNumber } from "@/lib/format";
import { to } from "@/lib/links";
import { titleOf } from "@/lib/review-evaluations/names";
import { INSTRUCTION_KINDS, TOLD, UNTRIED } from "@/lib/review-evaluations/words";
import { KindLabel } from "./frame";
import { InstructionsLink, VersionId } from "./names";

type Version = Json<InstructionsVersion>;

const ABOUT: Record<InstructionsFor, string> = {
  reviewer:
    "What the model that reviews is told and given. Each change makes a new version, named after its day.",
  judge:
    "What the model that grades is told and given. Scores from before a change cannot be compared with later ones.",
};

/** Every version of what the models are told, and which of them were tried. */
export function InstructionsPage() {
  const filters = useFilters();
  const whom = filters.get("for") === "judge" ? "judge" : "reviewer";
  const query = useApi<InstructionsVersion[]>("/evaluations/instructions");
  return (
    <Page title="Instructions" note={ABOUT[whom]}>
      <FilterRow>
        <Choice filters={filters} name="for" label="Whose instructions" options={optionsOf(TOLD)} />
      </FilterRow>
      <Loaded query={query}>
        {(all) => <Versions versions={all.filter((version) => version.for === whom)} />}
      </Loaded>
    </Page>
  );
}

function Versions({ versions }: { versions: Version[] }) {
  if (!versions.length)
    return (
      <Panel>
        <Nothing>
          Auto review writes them down when it starts, or when an evaluation does. It has not done
          so yet.
        </Nothing>
      </Panel>
    );
  return (
    <Panel>
      <Table>
        <Head>
          <Row>
            <Column>Version</Column>
            <Column className="max-md:hidden">What changed</Column>
            <Column>Evaluations with it</Column>
          </Row>
        </Head>
        <Body>
          {versions.map((version) => (
            <Row key={version.version}>
              <Cell className="min-w-40">
                <InstructionsLink version={version.version} row />
                {version.inUse && <span className="whitespace-nowrap">, in use now</span>}
                <p>
                  <VersionId>{version.version}</VersionId>
                </p>
              </Cell>
              <Cell className="max-md:hidden">
                <Changes version={version} first={version === versions.at(-1)} />
              </Cell>
              <Cell>
                <Tried version={version} />
              </Cell>
            </Row>
          ))}
        </Body>
      </Table>
    </Panel>
  );
}

/** What is not the same as in the version before it. */
function Changes({ version: { changes, lost }, first }: { version: Version; first: boolean }) {
  if (!changes)
    return (
      <span className="text-muted-foreground">
        {lost
          ? "Its text was not kept"
          : first
            ? "The first one"
            : "The text of the one before was not kept"}
      </span>
    );
  const said = { added: "new", removed: "gone", changed: "" };
  return (
    <ul className="grid gap-0.5">
      {changes.map(({ kind, name, change }) => (
        <li key={`${kind} ${name}`}>
          <span className="text-muted-foreground">{INSTRUCTION_KINDS[kind]}</span>
          {kind !== "limit" && ` ${name}`}
          {said[change] && <span className="text-muted-foreground">, {said[change]}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Evaluations that a row has room for. */
const NAMED = 3;

export function Tried({
  version: { evaluations, inUse },
  all = false,
}: {
  version: Pick<Version, "evaluations" | "inUse">;
  all?: boolean;
}) {
  if (!evaluations.length)
    return inUse ? <State word={UNTRIED} /> : <span className="text-muted-foreground">None</span>;
  const shown = all ? evaluations : evaluations.slice(0, NAMED);
  return (
    <ul className="grid gap-0.5">
      {shown.map((evaluation) => (
        <li key={evaluation.id} className="flex flex-wrap items-center gap-x-2">
          <Link to={to.evaluation(evaluation.id)} className={LINK}>
            {titleOf(evaluation)}
          </Link>
          {/* What a judge is told is in the evaluations of both kinds. */}
          {evaluation.kind === "judges" && <KindLabel kind="judges" />}
        </li>
      ))}
      {evaluations.length > shown.length && (
        <li className="text-muted-foreground">
          and {formatNumber(evaluations.length - shown.length)} more
        </li>
      )}
    </ul>
  );
}
