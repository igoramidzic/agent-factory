import { ApiError } from "@af/client/browser";
import type {
  ReviewDetail,
  ReviewJobRef,
  ReviewQuestion,
  ReviewPin,
  ReviewTrace,
} from "@af/core/api-contract";
import { ArrowUpRightIcon, CircleCheckIcon, CircleXIcon, ClockIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { jump } from "@/components/review-diff";
import { ReviewFixButton } from "@/components/review-fix";
import { Button } from "@/components/ui/button";
import { errorMessage, formatDuration } from "@/lib/format";
import { useSession } from "@/lib/session";

const labels = {
  branch: "Branch pipeline",
  "merge-request": "Merge request pipeline",
  "merged-result": "Merged result · synthetic commit",
  waiting: "No pipeline reported for this commit",
  outdated: "Previous commit · waiting for a current pipeline",
  "cross-project": "Cross-project pipeline unavailable",
  unsupported: "Pipeline revision could not be verified",
};

type Props = { detail: ReviewDetail; refresh: () => void; clear: () => void };

export function JobExcerpt({ lines }: { lines: ReviewTrace["lines"] }) {
  return (
    <div className="grid min-w-0 gap-1 bg-muted p-3 text-xs">
      <span className="mb-1 font-medium text-muted-foreground">
        Selected log lines · sensitive or unrelated lines omitted
      </span>
      {lines.map(({ number, text }) => (
        <div key={number} className="flex items-baseline gap-3 font-mono">
          <span className="shrink-0 text-muted-foreground">{number}</span>
          <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">{text}</span>
        </div>
      ))}
    </div>
  );
}

function FailedJob({
  detail,
  pin,
  selection,
  refresh,
  clear,
  select,
  active,
}: Props & {
  pin: ReviewPin;
  selection: ReviewJobRef;
  select: () => void;
  active: boolean;
}) {
  const { client } = useSession();
  const [excerpt, setTrace] = useState<ReviewTrace>();
  const trace = active ? excerpt : undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const retry = useRef<ReviewQuestion | null>(null);
  async function load(ask: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (ask) {
        retry.current ??= {
          pin,
          job: selection,
          question: "Explain the failure in GitLab job #" + selection.job + ".",
          requestId: crypto.randomUUID(),
        };
        await client.askReview(retry.current);
        retry.current = null;
        refresh();
      } else {
        setTrace(undefined);
        select();
        setTrace(await client.reviewTrace(pin, selection));
      }
    } catch (reason) {
      if (reason instanceof ApiError && [403, 404, 409].includes(reason.status)) {
        clear();
        refresh();
      } else setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        aria-expanded={!!trace}
        onClick={() => (trace ? setTrace(undefined) : void load(false))}
      >
        {trace ? "Hide excerpt" : busy ? "Loading…" : "View excerpt"}
      </Button>
      {trace && (
        <div className="grid w-full min-w-0 gap-2">
          <JobExcerpt lines={trace.lines} />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy || detail.chat?.busy} onClick={() => void load(true)}>
              Explain failure
            </Button>
            <ReviewFixButton
              pin={pin}
              chat={detail.chat}
              selection={selection}
              clear={clear}
              refresh={refresh}
              onTraceUnavailable={(message) => {
                setTrace(undefined);
                setError(message);
              }}
            />
            <span className="text-muted-foreground">Includes these lines in chat.</span>
          </div>
        </div>
      )}
      {error && (
        <span className="w-full text-negative" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

export function ReviewJobs(props: Props) {
  const { pin, ci } = props.detail;
  const [params, setParams] = useSearchParams();
  const [all, setAll] = useState(false);
  const jobs = [...(ci?.jobs ?? [])].sort(
    (a, b) => Number(b.status === "failed") - Number(a.status === "failed"),
  );
  const selected = params.has("thread") ? 0 : Number(params.get("job"));
  const found = jobs.some((job) => job.id === selected);
  useEffect(() => {
    if (found) jump("job-" + selected);
  }, [found, selected]);
  if (!pin || !ci) return null;
  const visible = jobs.filter(
    (job, i) => all || i < 4 || job.id === selected || job.status === "failed",
  );
  return (
    <section className="grid min-w-0 gap-2 text-xs" aria-label="GitLab CI">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold">GitLab CI</h2>
        <span>{labels[ci.kind]}</span>
        {ci.url && (
          <a
            className="inline-flex items-center gap-0.5 text-info hover:underline"
            href={ci.url}
            rel="noreferrer"
            target="_blank"
          >
            #{ci.pipeline} <ArrowUpRightIcon className="size-3" />
          </a>
        )}
        {ci.sha && <code>{ci.sha.slice(0, 12)}</code>}
        {ci.status !== "unavailable" && <strong>{ci.status}</strong>}
      </div>
      {ci.jobs === null && ci.status !== "unavailable" && (
        <p>Jobs unavailable. Check your access in GitLab.</p>
      )}
      {ci.jobs?.length === 0 && <p>No jobs reported yet.</p>}
      {!!selected && !found && (
        <p className="text-muted-foreground">The selected job is no longer current.</p>
      )}
      {!!jobs.length && (
        <div className="divide-y border-y">
          {visible.map((job) => {
            const failed = job.status === "failed";
            const Icon = failed
              ? CircleXIcon
              : job.status === "success"
                ? CircleCheckIcon
                : ClockIcon;
            return (
              <article
                key={job.id}
                id={"job-" + job.id}
                tabIndex={-1}
                className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-2 py-2 focus-visible:ring-1 aria-current:bg-muted/50"
                aria-current={selected === job.id}
              >
                <Icon
                  aria-hidden
                  className={
                    failed
                      ? "size-4 text-negative"
                      : job.status === "success"
                        ? "size-4 text-positive"
                        : "size-4 text-muted-foreground"
                  }
                />
                <span className="text-muted-foreground">{job.stage}</span>
                <a
                  href={job.url}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 grow font-medium text-info hover:underline"
                >
                  {job.name} <ArrowUpRightIcon className="inline size-3" />
                </a>
                {job.duration !== null && (
                  <span className="tabular-nums text-muted-foreground">
                    {formatDuration(job.duration * 1000)}
                  </span>
                )}
                <span>
                  {job.status}
                  {job.optional && " · optional"}
                </span>
                {job.erased ? (
                  <span>Log erased</span>
                ) : (
                  failed &&
                  ci.traces &&
                  ci.pipeline &&
                  pin.state === "opened" && (
                    <FailedJob
                      {...props}
                      active={selected === job.id}
                      key={JSON.stringify([pin, ci.pipeline, ci.sha])}
                      pin={pin}
                      selection={{ kind: "job", pipeline: ci.pipeline, job: job.id }}
                      select={() =>
                        setParams(
                          (prior) => {
                            prior.delete("thread");
                            prior.set("job", String(job.id));
                            return prior;
                          },
                          { replace: true, preventScrollReset: true },
                        )
                      }
                    />
                  )
                )}
              </article>
            );
          })}
        </div>
      )}
      {visible.length < jobs.length && (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          Show all {jobs.length} jobs
        </Button>
      )}
      {ci.partial && <p>Partial job list. See the full pipeline in GitLab.</p>}
    </section>
  );
}
