import type { RepositoryRequest, RepositoryRequestDetail } from "@af/core/api-contract";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  CheckIcon,
  ExternalLinkIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { commentText, Markdown } from "@/components/markdown";
import { CHECKS, REQUEST_WORDS } from "@/components/requests-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/hooks/use-now";
import { errorMessage, formatAge } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

/** Never told by colour alone: each state has its own icon and word. */
const STATES: Record<
  RepositoryRequest["state"] | "draft",
  { label: string; icon: LucideIcon; chip: string }
> = {
  open: { label: "Open", icon: GitPullRequestIcon, chip: "bg-positive/10 text-positive" },
  draft: { label: "Draft", icon: GitPullRequestDraftIcon, chip: "bg-muted text-muted-foreground" },
  merged: { label: "Merged", icon: GitMergeIcon, chip: "bg-info/10 text-info" },
  closed: { label: "Closed", icon: GitPullRequestClosedIcon, chip: "bg-negative/10 text-negative" },
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-input px-3 py-3">
      <h3 className="mb-2 text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

/**
 * One pull or merge request, read in the panel: what its page on the host opens on.
 * The row it was opened from fills the heading while the rest is on its way.
 */
export function RequestDetail({
  taskId,
  provider,
  summary,
  onBack,
}: {
  taskId: string;
  provider: RepositoryRequestDetail["provider"];
  summary: RepositoryRequest | Pick<RepositoryRequest, "number" | "url">;
  onBack: () => void;
}) {
  const { client } = useSession();
  const words = REQUEST_WORDS[provider];
  const now = useNow(30_000);
  const detail = useQuery({
    queryKey: ["task-requests", taskId, "detail", summary.number],
    queryFn: () => client.taskRequest(taskId, summary.number),
    staleTime: 30_000,
  });
  const item = detail.data ?? ("state" in summary ? summary : undefined);
  const full = detail.data;
  const state = item && STATES[item.state === "open" && item.draft ? "draft" : item.state];
  const checks = item?.checks && CHECKS[item.checks];
  const description = full ? commentText(full.description) : "";
  return (
    <article
      aria-label={`${words.sign}${summary.number} ${item?.title ?? ""}`.trim()}
      className="flex h-full flex-col text-sm"
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-input pr-2 pl-1">
        <Button type="button" variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeftIcon data-icon="inline-start" />
          {words.many}
        </Button>
        <Button asChild variant="ghost" size="icon-sm" className="ml-auto text-muted-foreground">
          <a
            href={item?.url ?? summary.url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${words.sign}${summary.number} in ${words.host}`}
            title={`Open in ${words.host}`}
          >
            <ExternalLinkIcon />
          </a>
        </Button>
      </div>
      <div className="panel-scroll min-h-0 flex-1 overflow-y-auto">
        {item && state && (
          <header className="flex flex-col gap-2 px-3 py-3">
            <h2 className="text-base font-medium wrap-anywhere">{item.title}</h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span className={cn("flex items-center gap-1 px-1.5 py-0.5 font-medium", state.chip)}>
                <state.icon aria-hidden="true" className="size-3.5" />
                {state.label}
              </span>
              <span className="wrap-anywhere">
                {words.sign}
                {item.number} · {item.author ?? "Someone"}{" "}
                {provider === "gitlab" ? "requested to merge" : "wants to merge"}{" "}
                <code className="bg-muted px-1 py-px font-mono text-[0.6875rem]">
                  {item.sourceBranch}
                </code>{" "}
                into{" "}
                <code className="bg-muted px-1 py-px font-mono text-[0.6875rem]">
                  {item.targetBranch}
                </code>{" "}
                {formatAge(item.createdAt, now)}
              </span>
            </div>
            {full && full.files !== null && (
              <p className="text-xs text-muted-foreground tabular-nums">
                <span className="text-positive">+{full.additions ?? 0}</span>{" "}
                <span className="text-negative">−{full.deletions ?? 0}</span> ·{" "}
                {full.files === 1 ? "1 file" : `${full.files} files`} changed · updated{" "}
                {formatAge(full.updatedAt, now)}
              </p>
            )}
            {item.labels.length > 0 && (
              <div className="flex flex-wrap gap-1 text-xs text-muted-foreground">
                {item.labels.map((label) => (
                  <span
                    key={label.name}
                    className="flex max-w-40 items-center gap-1 border border-input px-1.5 py-0.5"
                  >
                    {label.color && (
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0"
                        style={{ backgroundColor: label.color }}
                      />
                    )}
                    <span className="truncate">{label.name}</span>
                  </span>
                ))}
              </div>
            )}
          </header>
        )}
        {detail.isPending ? (
          <div aria-busy="true" className="flex flex-col gap-2 border-t border-input px-3 py-3">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-5/6" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ) : !full ? (
          <div className="border-t border-input p-3">
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                {errorMessage(detail.error)}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void detail.refetch()}
                >
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          </div>
        ) : (
          <>
            <Section title="Description">
              {description ? (
                <Markdown text={description} />
              ) : (
                <p className="text-muted-foreground">No description.</p>
              )}
            </Section>
            <Section title={words.runs}>
              {checks ? (
                <p className={cn("flex items-center gap-1.5", checks.tone)}>
                  <checks.icon aria-hidden="true" className="size-4 shrink-0" />
                  {words.runs} {checks.label}
                </p>
              ) : (
                <p className="text-muted-foreground">Nothing has run for the latest commit.</p>
              )}
              {full.runs.length > 0 && (
                <ul aria-label={`${words.runs} jobs`} className="mt-2 flex flex-col gap-1">
                  {full.runs.map((run, index) => {
                    const status = CHECKS[run.status];
                    return (
                      <li key={index} className="flex items-center gap-1.5 text-xs">
                        <span className={status.tone} title={status.label}>
                          <status.icon aria-hidden="true" className="size-3.5 shrink-0" />
                        </span>
                        {run.url ? (
                          <a
                            href={run.url}
                            target="_blank"
                            rel="noreferrer"
                            className="truncate underline-offset-4 hover:underline"
                          >
                            {run.name}
                          </a>
                        ) : (
                          <span className="truncate">{run.name}</span>
                        )}
                        <span className="text-muted-foreground">{status.label}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Section>
            <Section title="Approvals">
              {full.approvedBy.length ? (
                <p className="flex items-center gap-1.5 text-positive">
                  <CheckIcon aria-hidden="true" className="size-4 shrink-0" />
                  Approved by {full.approvedBy.join(", ")}
                </p>
              ) : full.approved ? (
                <p className="flex items-center gap-1.5 text-positive">
                  <CheckIcon aria-hidden="true" className="size-4 shrink-0" />
                  Approved
                </p>
              ) : (
                <p className="text-muted-foreground">No approvals yet.</p>
              )}
            </Section>
            {full.commits.length > 0 && (
              <Section title={full.commits.length === 1 ? "1 commit" : "Latest commits"}>
                <ul className="flex flex-col gap-1.5">
                  {full.commits.map((commit) => (
                    <li key={commit.sha} className="flex items-baseline gap-2 text-xs">
                      <code className="shrink-0 font-mono text-[0.6875rem] text-muted-foreground">
                        {commit.sha.slice(0, 7)}
                      </code>
                      <span className="min-w-0 flex-1 truncate" title={commit.title}>
                        {commit.title}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {formatAge(commit.at, now)}
                      </span>
                    </li>
                  ))}
                </ul>
              </Section>
            )}
            <Section title="Activity">
              {full.notes.length ? (
                <ul className="flex flex-col gap-3">
                  {full.notes.map((note, index) => (
                    <li key={index} className="flex flex-col gap-1">
                      <p className="text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">
                          {note.author ?? "Someone"}
                        </span>{" "}
                        commented {formatAge(note.at, now)}
                      </p>
                      <Markdown text={commentText(note.body)} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">No comments yet.</p>
              )}
            </Section>
          </>
        )}
      </div>
    </article>
  );
}
