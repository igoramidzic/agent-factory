import { useParams } from "react-router";
import type { Finding, FindingOutcome, ReviewDetail } from "../../../server/reviews";
import { HostIcon, OutLink, Slug } from "@/components/code";
import { Fact, Facts } from "@/components/facts";
import { FindingCard } from "@/components/finding";
import { Loaded } from "@/components/loaded";
import { Nothing, Page, PageHeader, Panel, Section } from "@/components/page";
import { Prose } from "@/components/prose";
import { State } from "@/components/state";
import { Ago, Running, Until } from "@/components/time";
import { Written } from "@/components/written";
import { useApi, type Json } from "@/lib/api";
import { count, formatDuration, shortSha } from "@/lib/format";
import { HOSTS, to, webUrl } from "@/lib/links";
import { REASONS, REVIEW_WORDS, TRIES } from "@/lib/words";

type Detail = Json<ReviewDetail>;

const ABOVE = { label: "Reviews", to: to.reviews() };

export function ReviewPage() {
  const { id = "" } = useParams();
  const query = useApi<ReviewDetail>(`/reviews/${id}`, {}, { every: 10_000, keep: false });
  return (
    <Page title={query.data ? `${query.data.project} ${query.data.number}` : "A review"}>
      <Loaded query={query} above={ABOVE}>
        {(review) => <Review review={review} />}
      </Loaded>
    </Page>
  );
}

const outcomeOf = ({ state }: Json<Finding>, closed: boolean): FindingOutcome =>
  state === "open" && closed ? "left" : state;

function Review({ review }: { review: Detail }) {
  const { provider, project, number, status, reason, findings, closed, overview, omitted } = review;
  const { stage, attempts, startedAt, reviewedAt } = review;
  const reviewing = stage === "reviewing";
  // One that was put aside is not tried again, whatever its number says.
  const tried = attempts > 0 && status !== "done" && status !== "skipped";
  const open = findings.filter(({ state }) => state === "open");
  const settled = findings.filter(({ state }) => state !== "open");
  return (
    <>
      <PageHeader
        above={ABOVE}
        title={
          <span className="flex items-start gap-2.5">
            <HostIcon provider={provider} className="mt-1 size-5" />
            <span>
              <Slug>{project}</Slug> {provider === "gitlab" ? "!" : "#"}
              {number}
            </span>
          </span>
        }
        description={`A ${provider === "gitlab" ? "merge" : "pull"} request${review.author ? ` by ${review.author}` : ""}${closed ? ", merged or closed" : ""}.`}
        actions={<OutLink href={webUrl(review.url)}>Open on {HOSTS[provider]}</OutLink>}
      />
      <Panel className="grid gap-4 p-4">
        <Facts>
          <Fact label="State">
            <State word={REVIEW_WORDS[status]}>
              {reviewing && startedAt ? (
                <>
                  {REVIEW_WORDS.running.label} for <Running since={startedAt} />
                </>
              ) : null}
            </State>
          </Fact>
          <Fact label={reviewedAt ? "Last review" : "Pushed"}>
            <Ago at={reviewedAt ?? review.queuedAt} />
            {review.reviewedSha && (
              <span className="text-muted-foreground">
                {" "}
                at <Sha>{review.reviewedSha}</Sha>
              </span>
            )}
          </Fact>
          <Fact label="Newest commit">
            <Sha>{review.headSha}</Sha>
            {review.reviewedSha && review.headSha !== review.reviewedSha && (
              <span className="text-muted-foreground"> is not reviewed yet</span>
            )}
          </Fact>
          <Fact label="Watched as part of">{review.scope}</Fact>
          {review.seconds !== null && status === "done" && (
            <Fact label="From push to review">
              {formatDuration(review.seconds * 1000)}
              {startedAt && reviewedAt && (
                <span className="text-muted-foreground">
                  , of which the review took{" "}
                  {formatDuration(Date.parse(reviewedAt) - Date.parse(startedAt))}
                </span>
              )}
            </Fact>
          )}
          {stage && !reviewing && (
            <Fact label="In the queue">
              <Waiting stage={stage} dueAt={review.dueAt} />
            </Fact>
          )}
          {tried && (
            <Fact label="Tries">
              {attempts} of {TRIES}
              {startedAt && !reviewing && (
                <span className="text-muted-foreground">
                  , the last one <Ago at={startedAt} />
                </span>
              )}
            </Fact>
          )}
        </Facts>
        {reason && (
          <div className="border-l-2 pl-3">
            <p>
              {REASONS[reason].label}
              {/* It gets another one, or has it right now. */}
              {stage && " on the last try"}.
            </p>
            <p className="text-muted-foreground">
              {REASONS[reason].text}
              {status === "failed" && " It gets a new review with its next push."}
            </p>
          </div>
        )}
      </Panel>
      {(status === "done" || findings.length > 0) && (
        <Section
          title={
            open.length
              ? `${count(open.length, "open finding")}${closed ? ", left when it was closed" : ""}`
              : settled.length
                ? "No open findings"
                : "No findings"
          }
        >
          <Panel>
            {open.length ? (
              <ul className="divide-y">
                {open.map((finding) => (
                  <FindingCard
                    key={finding.id}
                    finding={finding}
                    outcome={outcomeOf(finding, closed)}
                  />
                ))}
              </ul>
            ) : (
              <Nothing>
                {settled.length
                  ? "All that it had found is settled."
                  : "It read the change and had nothing to say."}
              </Nothing>
            )}
          </Panel>
        </Section>
      )}
      {settled.length > 0 && (
        <Section title={count(settled.length, "settled finding")}>
          <Panel>
            <ul className="divide-y">
              {settled.map((finding) => (
                <FindingCard
                  key={finding.id}
                  finding={finding}
                  outcome={outcomeOf(finding, closed)}
                />
              ))}
            </ul>
          </Panel>
        </Section>
      )}
      {overview && (
        <Section
          title="Its overview"
          description="The comment that it keeps up to date on the request."
        >
          <Panel className="p-4">
            <p className="max-w-3xl leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
              <Prose>{overview}</Prose>
            </p>
          </Panel>
        </Section>
      )}
      {(omitted.length > 0 || review.partial) && (
        <Section
          title="What it did not read"
          description={
            review.partial
              ? "The change is so large that the code host did not list all of it."
              : "The review says so as well."
          }
        >
          {omitted.length > 0 && (
            <Panel>
              <ul className="divide-y">
                {omitted.map(({ path, why }) => (
                  <li
                    key={path}
                    className="flex flex-wrap justify-between gap-x-6 gap-y-0.5 px-4 py-2"
                  >
                    <Written>{path}</Written>
                    <span className="text-muted-foreground">{WHY[why]}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </Section>
      )}
    </>
  );
}

const WHY: Record<Detail["omitted"][number]["why"], string> = {
  kind: "Generated or binary",
  size: "Too large",
  protected: "May hold secrets",
};

const Sha = ({ children }: { children: string }) => (
  <span title={children} className="font-mono text-[0.8125rem]">
    {shortSha(children)}
  </span>
);

function Waiting({
  stage,
  dueAt,
}: {
  stage: Exclude<Detail["stage"], "reviewing" | null>;
  dueAt: string;
}) {
  switch (stage) {
    case "ready":
    case "lost":
      return "In line for a place";
    case "settling":
      return (
        <>
          Starts <Until at={dueAt} />
        </>
      );
    case "retry":
      return (
        <>
          Tries again <Until at={dueAt} />
        </>
      );
    case "held":
      return "On hold, because its group cannot be reached";
    case "unwatched":
      return "On hold, because the settings no longer name it";
    default:
      return null;
  }
}
