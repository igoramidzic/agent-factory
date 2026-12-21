import {
  REQUEST_STATES,
  type RepositoryRequest,
  type RepositoryRequests,
  type RequestScope,
  type RequestState,
} from "@af/core/api-contract";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import {
  ChevronsRightIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CirclePauseIcon,
  CircleSlashIcon,
  CircleXIcon,
  CogIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  CheckIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LoadMore } from "@/components/load-more";
import { RequestDetail } from "@/components/request-detail";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/use-now";
import { errorMessage, formatAge } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

type Provider = RepositoryRequests["provider"];

/** Each host's own words for the same thing, so the list reads the way it does there. */
export const REQUEST_WORDS = {
  github: {
    many: "Pull requests",
    some: "pull requests",
    host: "GitHub",
    sign: "#",
    runs: "Checks",
  },
  gitlab: {
    many: "Merge requests",
    some: "merge requests",
    host: "GitLab",
    sign: "!",
    runs: "Pipeline",
  },
} as const satisfies Record<Provider, Record<string, string>>;

const STATE_LABELS: Record<RequestState, string> = {
  open: "Open",
  merged: "Merged",
  closed: "Closed",
  all: "All",
};

/** Never told by colour alone: each state of a pipeline has its own icon and word. */
export const CHECKS: Record<
  NonNullable<RepositoryRequest["checks"]>,
  { label: string; icon: LucideIcon; tone: string }
> = {
  passed: { label: "passed", icon: CircleCheckIcon, tone: "text-positive" },
  failed: { label: "failed", icon: CircleXIcon, tone: "text-negative" },
  running: { label: "running", icon: CircleDotIcon, tone: "text-info" },
  pending: { label: "pending", icon: CirclePauseIcon, tone: "text-warning" },
  canceled: { label: "canceled", icon: CircleSlashIcon, tone: "text-muted-foreground" },
  skipped: { label: "skipped", icon: ChevronsRightIcon, tone: "text-muted-foreground" },
  manual: { label: "waiting for a manual action", icon: CogIcon, tone: "text-muted-foreground" },
};

type Pages = InfiniteData<RepositoryRequests, string | undefined>;
const listKey = (taskId: string) => ["task-requests", taskId] as const;

function useTaskRequests(taskId: string, scope: RequestScope, state: RequestState) {
  const { client } = useSession();
  return useInfiniteQuery({
    queryKey: [...listKey(taskId), scope, state],
    queryFn: ({ pageParam }) => client.taskRequests(taskId, state, pageParam, scope),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 30_000,
    // Another tab's list stays, faded out, until this one's arrives.
    placeholderData: keepPreviousData,
  });
}

/** How long a list takes to fade out before the next one is asked for. */
const FADE_OUT_MS = 150;

const reducedMotion = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface RequestView {
  scope: RequestScope;
  /** The state each scope was last read by. */
  states: Record<RequestScope, RequestState>;
}

const SCOPES: { id: RequestScope; label: string }[] = [
  { id: "chat", label: "This chat" },
  { id: "repository", label: "Repository" },
];

/**
 * Pull or merge requests laid out the way GitLab lists them: a tab per state with its
 * count, then one row per request. It opens on the chat's own, with the repository's
 * one click away. A row opens the request here, in the panel.
 */
export function RequestsPanel({ taskId, provider }: { taskId: string; provider: Provider }) {
  const words = REQUEST_WORDS[provider];
  // A chat has a handful, whatever became of them. A repository is read by what is open.
  const [view, setView] = useState<RequestView>({
    scope: "chat",
    states: { chat: "all", repository: "open" },
  });
  // Where someone just went: the tabs show it at once, while the list fades out first.
  const [leaving, setLeaving] = useState<RequestView | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const chosen = leaving ?? view;
  const go = (next: RequestView) => {
    clearTimeout(timer.current);
    if (reducedMotion()) {
      setLeaving(null);
      setView(next);
      return;
    }
    setLeaving(next);
    timer.current = setTimeout(() => {
      setView(next);
      setLeaving(null);
    }, FADE_OUT_MS);
  };
  const setScope = (scope: RequestScope) => go({ ...chosen, scope });
  const setState = (next: RequestState) =>
    go({ ...chosen, states: { ...chosen.states, [chosen.scope]: next } });
  const { scope } = view;
  const state = view.states[scope];
  const shownScope = chosen.scope;
  const shownState = chosen.states[shownScope];
  const [opened, setOpened] = useState<RepositoryRequest | null>(null);
  const list = useTaskRequests(taskId, scope, state);
  const queryClient = useQueryClient();
  const now = useNow(30_000);
  const pages = list.data?.pages;
  // Counts arrive with every page. Until this state's own, show another tab's.
  const loaded =
    (list.isPlaceholderData ? undefined : pages?.[0]) ??
    queryClient
      .getQueriesData<Pages>({ queryKey: [...listKey(taskId), scope] })
      .map(([, data]) => data?.pages[0])
      .find((page) => page !== undefined);
  const items = pages?.flatMap((page) => page.items) ?? [];
  const refresh = () => void queryClient.invalidateQueries({ queryKey: listKey(taskId) });
  const panelId = `requests-${taskId}`;
  const hidden = leaving !== null || list.isPlaceholderData;
  if (opened)
    return (
      <RequestDetail
        taskId={taskId}
        provider={provider}
        summary={opened}
        onBack={() => setOpened(null)}
      />
    );
  return (
    <div className="flex h-full flex-col text-sm">
      <div
        role="group"
        aria-label={`Whose ${words.some}`}
        className="flex shrink-0 gap-1 border-b border-input px-3 py-2"
      >
        {SCOPES.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={shownScope === id}
            onClick={() => setScope(id)}
            className={cn(
              "h-7 cursor-pointer border border-input px-2.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring",
              shownScope === id
                ? "border-foreground bg-foreground text-background"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex shrink-0 items-end gap-2 border-b border-input pr-2 pl-3">
        <div
          role="tablist"
          aria-label={`${words.many} by state`}
          className="flex min-w-0 flex-1 gap-4 overflow-x-auto"
        >
          {REQUEST_STATES.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={shownState === id}
              aria-controls={panelId}
              onClick={() => setState(id)}
              className={cn(
                "-mb-px flex h-10 shrink-0 cursor-pointer items-center gap-1.5 border-b-2 border-transparent text-muted-foreground outline-none",
                "hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
                shownState === id && "border-foreground font-medium text-foreground",
              )}
            >
              {STATE_LABELS[id]}{" "}
              {loaded && (
                <span className="bg-muted px-1.5 py-0.5 text-xs leading-none font-normal text-muted-foreground tabular-nums">
                  {loaded.counts[id]}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="flex h-10 shrink-0 items-center gap-1 text-muted-foreground">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Refresh ${words.some}`}
            title="Refresh"
            disabled={list.isFetching}
            onClick={refresh}
          >
            <RefreshCwIcon className={cn(list.isFetching && "animate-spin")} />
          </Button>
          {loaded && (
            <Button asChild variant="ghost" size="icon-sm">
              <a
                href={loaded.url}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open ${words.some} in ${words.host}`}
                title={`Open in ${words.host}`}
              >
                <ExternalLinkIcon />
              </a>
            </Button>
          )}
        </div>
      </div>
      <div
        id={panelId}
        role="tabpanel"
        aria-label={`${STATE_LABELS[state]} ${words.some}${scope === "chat" ? " of this chat" : ""}`}
        aria-busy={list.isPending}
        className="panel-scroll min-h-0 flex-1 overflow-y-auto"
      >
        <div
          // A new list mounts afresh and fades in; the one it replaces fades out in place.
          key={`${scope}/${state}/${list.isPlaceholderData ? "held" : "shown"}`}
          data-state={hidden ? "leaving" : "shown"}
          className={cn(
            "transition-opacity duration-150 motion-reduce:transition-none",
            hidden ? "opacity-0" : "animate-in duration-200 fade-in-0 motion-reduce:animate-none",
          )}
        >
          {list.isPending ? null : list.isError && !pages ? (
            <div className="p-3">
              <Alert variant="destructive">
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  {errorMessage(list.error)}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void list.refetch()}
                  >
                    Retry
                  </Button>
                </AlertDescription>
              </Alert>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-muted-foreground">
              <GitPullRequestIcon aria-hidden="true" className="size-5" />
              <p>
                {state !== "all"
                  ? `There are no ${STATE_LABELS[state].toLowerCase()} ${words.some}.`
                  : scope === "chat"
                    ? `This chat has not opened any ${words.some} yet.`
                    : `This repository has no ${words.some} yet.`}
              </p>
              {scope === "chat" && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setScope("repository")}
                >
                  Show the repository’s
                </Button>
              )}
            </div>
          ) : (
            <>
              <ul>
                {items.map((item) => (
                  <RequestRow
                    key={item.number}
                    item={item}
                    provider={provider}
                    now={now}
                    listed={state}
                    current={scope === "repository" && item.sourceBranch === loaded?.chatBranch}
                    onOpen={() => setOpened(item)}
                  />
                ))}
              </ul>
              {list.isFetchNextPageError && (
                <p role="alert" className="px-3 py-2 text-negative">
                  {errorMessage(list.error)}
                </p>
              )}
              <LoadMore
                more={list.hasNextPage && !list.isFetchNextPageError}
                loading={list.isFetchingNextPage}
                onLoad={() => void list.fetchNextPage()}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function RequestRow({
  item,
  provider,
  now,
  listed,
  current,
  onOpen,
}: {
  item: RepositoryRequest;
  provider: Provider;
  now: number;
  listed: RequestState;
  current: boolean;
  onOpen: () => void;
}) {
  const words = REQUEST_WORDS[provider];
  const checks = item.checks && CHECKS[item.checks];
  // GitLab keeps "Draft:" in the title itself. Say it once.
  const draft = item.draft && !/^\s*(\[draft\]|draft:)/i.test(item.title);
  return (
    <li className="flex flex-col gap-1.5 border-b border-input px-3 py-2.5 @md:flex-row @md:gap-4">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <button
          type="button"
          onClick={onOpen}
          className="cursor-pointer text-left font-medium wrap-anywhere text-foreground outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
        >
          {draft && <span className="text-muted-foreground">Draft: </span>}
          {item.title}
        </button>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>
            {words.sign}
            {item.number} · created {formatAge(item.createdAt, now)}
            {item.author && ` by ${item.author}`}
          </span>
          <span
            title={`${item.sourceBranch} into ${item.targetBranch}`}
            className="flex max-w-40 items-center gap-1 bg-muted px-1.5 py-0.5 font-mono text-[0.6875rem]"
          >
            <GitBranchIcon aria-hidden="true" className="size-3 shrink-0" />
            <span className="sr-only">Target branch</span>
            <span className="truncate">{item.targetBranch}</span>
          </span>
          {current && (
            <span className="border border-input px-1.5 py-0.5 text-foreground">This chat</span>
          )}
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
      </div>
      <div className="flex shrink-0 flex-row items-center justify-between gap-3 text-xs text-muted-foreground @md:flex-col @md:items-end @md:justify-start @md:gap-1">
        <div className="flex items-center gap-3">
          {listed !== "open" && item.state !== "open" && (
            <span className="font-medium text-foreground uppercase">
              {item.state === "merged" ? "Merged" : "Closed"}
            </span>
          )}
          {checks && (
            <span
              role="img"
              aria-label={`${words.runs} ${checks.label}`}
              title={`${words.runs}: ${checks.label}`}
              className={checks.tone}
            >
              <checks.icon aria-hidden="true" className="size-4" />
            </span>
          )}
          {item.approved && (
            <span className="flex items-center gap-1 text-positive">
              <CheckIcon aria-hidden="true" className="size-3.5" />
              Approved
            </span>
          )}
          {item.comments > 0 && (
            <span
              className="flex items-center gap-1"
              title={`${item.comments} ${item.comments === 1 ? "comment" : "comments"}`}
            >
              <MessageSquareIcon aria-hidden="true" className="size-3.5" />
              <span className="sr-only">Comments</span>
              {item.comments}
            </span>
          )}
        </div>
        <span>updated {formatAge(item.updatedAt, now)}</span>
      </div>
    </li>
  );
}
