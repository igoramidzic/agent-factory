import type { ChatRepository, EventDto, TaskChanges, TaskDetailDto } from "@af/core/api-contract";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useChatRequests } from "@/hooks/use-chat-requests";
import { countChanges, publishing, sameRepository } from "@/lib/changes";
import { errorMessage } from "@/lib/format";
import { withPublished } from "@/lib/requests";
import { useSession } from "@/lib/session";
import { isActive } from "@/lib/task-list";

/** Without a repository, the changes are those of the one the chat is recorded in. */
export const taskChangesKey = (taskId: string, repository?: ChatRepository) => [
  "task-changes",
  taskId,
  ...(repository ? [repository.tla, repository.repo] : []),
];

/** Under the same key, so whatever has the changes read again does so for their summary. */
const summaryKey = (taskId: string, repository?: ChatRepository) => [
  ...taskChangesKey(taskId),
  "summary",
  ...(repository ? [repository.tla, repository.repo] : []),
];

type Read = { data: TaskChanges | undefined; dataUpdatedAt: number; error: Error | null };
type Changes = {
  /** The newest that is known, which for a chat may be without its diffs. */
  latest: TaskChanges | undefined;
  /** With the diffs, once they were asked for. */
  full: { data: TaskChanges | undefined; error: Error | null };
};
const changesOf = (full: Read, summary: Read): Changes => ({
  latest: summary.data && summary.dataUpdatedAt > full.dataUpdatedAt ? summary.data : full.data,
  full: { data: full.data, error: full.error },
});

/** The summary is on its way, and nothing is known yet. A chat does not wait for a second try. */
const awaited = (full: Read, summary: { isLoading: boolean; failureCount: number }) =>
  summary.isLoading && !summary.failureCount && !full.data;

/**
 * What the task changed, read again whenever it saves a new version. A chat has a summary,
 * which is there at once. Its diffs also ask the code host, so they wait for someone to look.
 */
function useTaskChanges(
  taskId: string,
  wanted: { full: boolean; summary: boolean },
  revision?: number,
  /** Where the chat is recorded. A push to another of its repositories changes that. */
  working?: string | null,
) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (revision) void queryClient.invalidateQueries({ queryKey: taskChangesKey(taskId) });
  }, [queryClient, taskId, revision]);
  const place = useRef(working);
  useEffect(() => {
    if (place.current && working && place.current !== working)
      void queryClient.invalidateQueries({ queryKey: taskChangesKey(taskId) });
    place.current = working ?? place.current;
  }, [queryClient, taskId, working]);
  const staleTime = revision ? 0 : Infinity;
  const full = useQuery({
    queryKey: taskChangesKey(taskId),
    queryFn: () => client.taskChanges(taskId),
    enabled: wanted.full,
    staleTime,
  });
  const summary = useQuery({
    queryKey: summaryKey(taskId),
    queryFn: () => client.taskChangesSummary(taskId),
    enabled: wanted.summary,
    staleTime,
  });
  return {
    ...changesOf(full, summary),
    error: wanted.summary ? summary.error : full.error,
    opening: awaited(full, summary),
  };
}

type OtherChanges = Changes & {
  repository: ChatRepository;
  /** What it is called beside the others. */
  name: string;
  opening: boolean;
};

const shortName = (repo: string) => repo.split("/").at(-1)!;

/** What the chat changed in its other repositories, each read on its own. */
function useOtherChanges(
  taskId: string,
  working: TaskChanges | undefined,
  /** The diffs are being looked at. */
  viewing: boolean,
): readonly OtherChanges[] {
  const { client } = useSession();
  const repositories = (working?.repositories ?? [])
    .filter((r) => !r.working && r.files > 0)
    .map(({ tla, repo }) => ({ tla, repo }));
  return useQueries({
    queries: [
      ...repositories.map((repository) => ({
        queryKey: taskChangesKey(taskId, repository),
        queryFn: () => client.taskChanges(taskId, repository),
        enabled: viewing,
      })),
      ...repositories.map((repository) => ({
        queryKey: summaryKey(taskId, repository),
        queryFn: () => client.taskChangesSummary(taskId, repository),
      })),
    ],
    combine: (results) =>
      repositories.map((repository, i) => {
        const summary = results[repositories.length + i]!;
        return {
          repository,
          name: shortName(repository.repo),
          ...changesOf(results[i]!, summary),
          opening: awaited(results[i]!, summary),
        };
      }),
  });
}

/** Events that end a turn. */
const ENDS = ["task.completed", "task.failed", "task.cancelled"];
/** The steps of a draft that change its files between two turns. */
const REVISED = ["restored", "discarded"];

/**
 * When the files a chat changed were last saved, which is what they are listed under. While a
 * turn runs, its own edits do not count yet: they are listed once it is over.
 */
export function lastEdited(events: readonly EventDto[], ended: boolean) {
  const lastEnd = events.findLast(({ type }) => ENDS.includes(type))?.seq ?? 0;
  return events.findLast(
    ({ type, seq, payload }) =>
      type === "draft" &&
      (REVISED.includes(String(payload.phase)) ||
        (payload.phase === "saved" && (ended || seq < lastEnd))),
  )?.seq;
}

/** The steps of a draft that leave something else to show. */
const SAVES = ["checkpoint", "saved", "partial", "restored", "discarded", "conflict", "failed"];

export type ChatChanges = ReturnType<typeof useChatChanges>;

/** What a chat changed so far in all its repositories, and whether publishing it holds the chat. */
export function useChatChanges({
  id,
  task,
  events,
  loading,
  transition,
  viewing,
  chosen,
}: {
  id: string;
  task: TaskDetailDto | undefined;
  events: readonly EventDto[];
  /** The chat's history is still on its way. */
  loading: boolean;
  /** The last event that moved the task on. */
  transition: EventDto | undefined;
  /** The diffs are being looked at. */
  viewing: boolean;
  /** Whose diffs to show. Without one, the first that has any. */
  chosen: ChatRepository | undefined;
}) {
  const conversation = task?.workflow === "conversation";
  // Once it stops, the conversation ends with the files it changed.
  const ended = !loading && task !== undefined && !isActive(task);
  const saved = conversation
    ? events.findLast(
        ({ type, payload }) =>
          (type === "publication" && !payload.progress) ||
          (type === "draft" && SAVES.includes(String(payload.phase))),
      )
    : undefined;
  const changes = useTaskChanges(
    id,
    conversation
      ? { full: viewing, summary: !!saved || viewing }
      : { full: viewing || ended, summary: false },
    conversation
      ? ended
        ? Math.max(transition?.seq ?? 0, saved?.seq ?? 0)
        : saved?.seq
      : undefined,
    task && [task.tla, task.repo].join("/"),
  );
  // Without a summary, what a chat shows would be out of date.
  const known = conversation && changes.error ? undefined : changes.latest;
  const others = useOtherChanges(id, conversation ? known : undefined, viewing);
  const working = changes.latest?.repositories?.find((r) => r.working);
  const touched = changes.latest?.repositories?.filter((r) => r.files > 0);
  // One without changes is only named while no other has any.
  const repositories = touched?.length || !working ? touched : [working];
  const other = others.find(({ repository }) =>
    chosen ? sameRepository(repository, chosen) : !!working && !working.files,
  );
  const { draft } = changes.latest ?? {};
  const publication = draft?.publication;
  // A push within a turn is a step of its work, and messages still reach the agent.
  const publishingNow = publishing(publication) && !publication?.answer;
  const counts = changes.latest && countChanges(draft?.allChanges ?? changes.latest.files);
  const changed = !!draft?.published?.link || !!saved || !!counts?.files;
  const problem = (other ?? changes).full.error ?? changes.error;
  // A sub-agent's work is taken over by the chat that started it.
  const own = conversation && !task.agent;
  const publishable = own ? known?.draft : undefined;
  // Several are told apart by name.
  const name = working && shortName(working.repo);
  // The repository it is recorded in can have none while another one does.
  const drafts = own
    ? [
        { repository: working, name, draft: publishable },
        ...others.map(({ repository, name, latest }) => ({
          repository,
          name,
          draft: latest?.draft,
        })),
      ]
    : [];
  const editedAt = conversation ? lastEdited(events, ended) : undefined;
  const edited =
    ended || editedAt !== undefined
      ? [
          { repository: working, name, files: (changed && known?.files) || [] },
          ...others.map(({ repository, name, latest }) => ({
            repository,
            name,
            files: latest?.files ?? [],
          })),
        ].filter(({ files }) => files.length > 0)
      : [];
  const listed = useChatRequests(task ? [task] : []).get(id);
  return {
    latest: changes.latest,
    others,
    opening: changes.opening || others.some((o) => o.opening),
    /** The last event that saved or published a draft. */
    saved,
    ended,
    /** There is something to show for the chat. */
    changed,
    counts,
    /** The files the conversation lists, by repository. */
    edited,
    /** The event they are listed under. Without one, they end the conversation. */
    editedAt,
    working,
    /** What the repository it is recorded in is called, in a chat with several. */
    name,
    /** The draft of the repository it is recorded in, where this chat can publish it. */
    draft: publishable,
    /** The drafts of all its repositories. */
    drafts,
    /** The requests it opened or pushed to. */
    requests: withPublished(
      own ? (listed ?? []) : [],
      drafts.map(({ draft }) => draft),
    ),
    publication,
    publishing: publishingNow,
    /** Its result is open, and one publication at a time holds the whole chat. */
    locked: publishingNow || publication?.phase === "uncertain" || publication?.phase === "missing",
    /** Exact text prepared by hand waits for the saved draft to be published. */
    prepared:
      !!publication &&
      publication.revision === publishable?.current?.id &&
      !publishable.partial &&
      (publication.phase === "ready" || publication.phase === "blocked"),
    /** What the panel shows. */
    shown: {
      repository: other?.repository,
      repositories: changes.error ? undefined : repositories,
      changes: other ? other.full.data : known && changes.full.data,
      error: problem ? errorMessage(problem) : undefined,
    },
  };
}
