import { Link, useParams } from "react-router";
import type { EvaluationDetail, Misjudged, Verdict } from "@af/admin-api";
import { LINK } from "@/components/code";
import { Choice, FilterRow } from "@/components/filters";
import { Fold } from "@/components/fold";
import { Loaded } from "@/components/loaded";
import { Intro, Nothing, Page, Panel } from "@/components/page";
import { Prose } from "@/components/prose";
import { State } from "@/components/state";
import { Written } from "@/components/written";
import { LIVE_MS, useApi, type Json } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { to } from "@/lib/links";
import { titleOf } from "@/lib/review-evaluations/names";
import { mistakeOf } from "@/lib/review-evaluations/results";
import { ALL_MISTAKES, MISTAKES, VERDICT_WORDS } from "@/lib/review-evaluations/words";
import { grouped } from "@/lib/utils";

type Detail = Json<EvaluationDetail>;

/** The findings to which a judge gave another grade than is known. */
export function MistakesPage() {
  const { id = "" } = useParams();
  const query = useApi<EvaluationDetail>(
    `/evaluations/${id}`,
    {},
    { every: (last) => (last?.state === "running" ? LIVE_MS : false), keep: false },
  );
  return (
    <Page
      title="Where it was wrong"
      within={[
        { label: query.data ? titleOf(query.data) : "Its evaluation", to: to.evaluation(id) },
      ]}
    >
      <Loaded query={query} single>
        {(evaluation) => <Mistakes evaluation={evaluation} />}
      </Loaded>
    </Page>
  );
}

function Mistakes({ evaluation: { misjudged, cases } }: { evaluation: Detail }) {
  const filters = useFilters();
  const kinds = grouped(misjudged, mistakeOf);
  const kind = ALL_MISTAKES.find((kind) => kind === filters.get("kind"));
  const shown = kind ? (kinds.get(kind) ?? []) : misjudged;
  const titles = new Map(cases.map(({ id, title }) => [id, title]));
  return (
    <>
      {misjudged.length > 0 && (
        <FilterRow>
          <Choice
            filters={filters}
            name="kind"
            label="How it was wrong"
            options={[
              { value: "all", label: "All", count: misjudged.length },
              ...ALL_MISTAKES.filter((one) => kinds.has(one) || one === kind).map((kind) => ({
                value: kind,
                label: MISTAKES[kind].short,
                count: kinds.get(kind)?.length ?? 0,
              })),
            ]}
          />
        </FilterRow>
      )}
      {kind && (
        <Intro>
          {MISTAKES[kind].label}. {MISTAKES[kind].text}
        </Intro>
      )}
      <Panel>
        {shown.length ? (
          <>
            <div
              aria-hidden="true"
              className={`${COLUMNS} border-b py-2 pr-4 pl-10 text-muted-foreground max-md:hidden`}
            >
              <span>Finding</span>
              <span>The judge said</span>
              <span>The right grade</span>
            </div>
            <ul className="divide-y">
              {shown.map((finding) => (
                <li key={finding.id}>
                  <Mistake
                    finding={finding}
                    request={titles.get(finding.caseId) ?? finding.caseId}
                  />
                </li>
              ))}
            </ul>
          </>
        ) : (
          <Nothing>
            {misjudged.length
              ? "It made no mistake of this kind."
              : "It gave every finding the grade that was known."}
          </Nothing>
        )}
      </Panel>
    </>
  );
}

const COLUMNS = "grid gap-x-4 gap-y-1 md:grid-cols-[minmax(0,1fr)_10rem_10rem]";

/** One line for each, so that many can be looked through. The texts are behind it. */
function Mistake({ finding, request }: { finding: Json<Misjudged>; request: string }) {
  const { title, problem, path, line, bug, bugTitle, because, verdict, said, trial } = finding;
  return (
    <Fold
      title={
        <span className={COLUMNS}>
          <span className="min-w-0">
            <span className="block font-medium [overflow-wrap:anywhere]">
              <Prose>{title}</Prose>
            </span>
            <span className="block text-muted-foreground">{request}</span>
          </span>
          <Grade label="The judge said" verdict={verdict} />
          <Grade label="The right grade" verdict={bug ? "found" : "false"} />
        </span>
      }
    >
      <div className="grid gap-4 border-t bg-muted/30 py-4 pr-4 pl-10">
        <dl className="grid max-w-3xl gap-4 leading-relaxed [overflow-wrap:anywhere]">
          <div>
            <dt className="text-muted-foreground">What the finding says</dt>
            <dd>
              <Prose>{problem}</Prose>
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Why the judge graded it so</dt>
            <dd>{said ? <Prose>{said}</Prose> : "It gave no reason."}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Why that is wrong</dt>
            <dd>
              {bug ? (
                <>
                  It reports a planted bug:{" "}
                  {bugTitle ? <Prose>{bugTitle}</Prose> : <Written>{bug}</Written>}
                </>
              ) : (
                <Prose>{because ?? "The finding is wrong."}</Prose>
              )}
            </dd>
          </div>
        </dl>
        <p className="text-muted-foreground">
          <Written>{`${path}:${line}`}</Written> ·{" "}
          <Link to={to.trial(trial)} className={LINK}>
            All that it graded in this pull request
          </Link>
        </p>
      </div>
    </Fold>
  );
}

/** Without its explanation, which would be a button inside of one. */
function Grade({ label, verdict }: { label: string; verdict: Verdict }) {
  const { text: _, ...word } = VERDICT_WORDS[verdict];
  return (
    <span className="flex gap-1.5">
      <span className="text-muted-foreground md:sr-only">{label}: </span>
      <State word={word} />
    </span>
  );
}
