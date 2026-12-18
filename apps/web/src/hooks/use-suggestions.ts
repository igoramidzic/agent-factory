import type {
  AutomationChange,
  ListSuggestionsResponse,
  StartSuggestionRequest,
  SuggestionDto,
} from "@af/core/api-contract";
import { ApiError } from "@af/client/browser";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { toast } from "sonner";
import { gitlabUnavailable } from "@/hooks/use-gitlab";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

import { readSuggestions } from "@/lib/suggestion-cache";

const suggestionsKey = (userId: string) => ["suggestions", userId];
const dismissalKey = (userId: string) => ["dismiss-suggestion", userId];
// Send rapid dismiss, undo and start clicks to the server in order.
const suggestionScope = (userId: string) => ({ id: `suggestions:${userId}` });
// Spread checks from browsers opened together across a 20-second window.
const REFRESH_MS = 110_000 + Math.floor(Math.random() * 20_000);

interface Dismissal {
  suggestion: SuggestionDto;
  index: number;
  dismissed: boolean;
  toastId?: string | number;
}

type SuggestionKey =
  | { kind?: "comment" | undefined; noteId: number }
  | { kind: "conflict" | "security"; revision: string };

/** Only send the identifiers. Legacy comment suggestions have no kind. */
function suggestionRef(suggestion: SuggestionKey) {
  if ("noteId" in suggestion) {
    const { kind, noteId } = suggestion;
    return kind ? { kind, noteId } : { noteId };
  }
  return { kind: suggestion.kind, revision: suggestion.revision };
}

/** Apply one change without replacing other rows or masking newer feedback. */
function applyDismissal(
  { suggestions }: ListSuggestionsResponse,
  { suggestion, index, dismissed }: Dismissal,
): ListSuggestionsResponse {
  const sameRequest = (s: SuggestionDto) =>
    s.project === suggestion.project && s.number === suggestion.number;
  if (dismissed) {
    return {
      suggestions: suggestions.filter((s) => {
        if (!sameRequest(s)) return true;
        if ("noteId" in suggestion) return !("noteId" in s) || s.noteId > suggestion.noteId;
        return s.kind !== suggestion.kind || s.revision !== suggestion.revision;
      }),
    };
  }
  if (
    suggestions.some(
      (s) => sameRequest(s) && (s.kind ?? "comment") === (suggestion.kind ?? "comment"),
    )
  )
    return { suggestions };
  return { suggestions: suggestions.toSpliced(index, 0, suggestion) };
}

/** GitLab feedback can arrive independently of task activity. */
export function useSuggestions() {
  const { client, user, suggestionsAvailable } = useSession();
  const query = useQuery({
    enabled: suggestionsAvailable !== false,
    queryKey: suggestionsKey(user.id),
    queryFn: () => client.listSuggestions(),
    initialData: () => (suggestionsAvailable === false ? undefined : readSuggestions(user.id)),
    initialDataUpdatedAt: 0,
    retry: false,
    staleTime: REFRESH_MS,
    refetchInterval: (query) => (gitlabUnavailable(query.state.error) ? false : REFRESH_MS),
  });
  // Keep the latest click visible even if a poll or an earlier write finishes first.
  const changes = useMutationState({
    filters: { mutationKey: dismissalKey(user.id), status: "pending" },
    select: (mutation) => mutation.state.variables as Dismissal,
  });
  // Keep the panel's current group stable while a dismissal is in flight.
  const data = useMemo(
    () => query.data && changes.reduce(applyDismissal, query.data),
    [query.data, changes],
  );
  return {
    data,
    error: query.error,
    isFetching: query.isFetching,
    refetch: query.refetch,
  };
}

export type SuggestionKind = NonNullable<SuggestionDto["kind"]>;
export const kindOf = (suggestion: SuggestionDto): SuggestionKind => suggestion.kind ?? "comment";
export type CommentSuggestion = Extract<SuggestionDto, { noteId: number }>;

/** What blocks a merge comes before what a reviewer said. */
const URGENCY: SuggestionKind[] = ["conflict", "security", "comment"];

/** One merge request and everything it needs, most urgent first. */
export interface SuggestionGroup {
  key: string;
  repoId: string;
  project: string;
  number: number;
  title: string;
  /** The merge request itself, without the comment or report a suggestion points at. */
  url: string;
  followUpId: string | null;
  needs: { suggestion: SuggestionDto; index: number }[];
}

export function groupSuggestions(suggestions: readonly SuggestionDto[]): SuggestionGroup[] {
  const groups = new Map<string, SuggestionGroup>();
  suggestions.forEach((suggestion, index) => {
    const { repoId, project, number, title, followUpId } = suggestion;
    const key = `${repoId}!${number}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, repoId, project, number, title, followUpId, url: "", needs: [] };
      groups.set(key, group);
    }
    if (!group.url || kindOf(suggestion) !== "security")
      group.url = suggestion.url.replace(/#.*$/, "");
    group.needs.push({ suggestion, index });
  });
  for (const { needs } of groups.values())
    needs.sort(
      (a, b) => URGENCY.indexOf(kindOf(a.suggestion)) - URGENCY.indexOf(kindOf(b.suggestion)),
    );
  return [...groups.values()];
}

/** The discussions behind a comment suggestion, read only once someone opens it. */
export function useSuggestionThreads(suggestion: CommentSuggestion | undefined) {
  const { client, user } = useSession();
  const queryClient = useQueryClient();
  const { repoId, number, noteId } = suggestion ?? {};
  const query = useQuery({
    enabled: suggestion !== undefined,
    queryKey: ["suggestion-threads", user.id, repoId, number, noteId],
    queryFn: () => client.suggestionThreads({ repoId: repoId!, number: number!, noteId: noteId! }),
    retry: false,
    staleTime: 60_000,
  });
  // A reviewer has resolved or added to it since the list was read.
  const stale = query.error instanceof ApiError && query.error.status === 409;
  useEffect(() => {
    if (stale) void queryClient.invalidateQueries({ queryKey: suggestionsKey(user.id) });
  }, [stale, queryClient, user.id]);
  return query;
}

export function useSuggestionGroups() {
  const query = useSuggestions();
  const found = gitlabUnavailable(query.error) ? undefined : query.data?.suggestions;
  return useMemo(() => groupSuggestions(found ?? []), [found]);
}

function useDismissal() {
  const { client, user } = useSession();
  const queryClient = useQueryClient();
  const queryKey = suggestionsKey(user.id);
  const { mutate } = useMutation({
    mutationKey: dismissalKey(user.id),
    scope: suggestionScope(user.id),
    mutationFn: ({ suggestion, dismissed }: Dismissal) =>
      client.setSuggestionDismissed({
        project: suggestion.project,
        number: suggestion.number,
        dismissed,
        ...suggestionRef(suggestion),
      }),
    onSuccess: async (_, change) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<ListSuggestionsResponse>(
        queryKey,
        (data) => data && applyDismissal(data, change),
      );
      // A task may have started from another suggestion for this MR while the
      // Undo toast was open. Keep its restored row subject to the server's check.
      if (!change.dismissed) void queryClient.invalidateQueries({ queryKey });
    },
    onError: (_, { dismissed, toastId, suggestion, index }) => {
      if (!queryClient.getQueryState(queryKey)) return;
      if (toastId !== undefined) toast.dismiss(toastId);
      if (dismissed) toast.error("Could not dismiss suggestion.");
      else
        toast.error("Could not undo dismissal.", {
          action: { label: "Try again", onClick: () => undo(suggestion, index) },
        });
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  function undo(suggestion: SuggestionDto, index: number) {
    if (queryClient.getQueryState(queryKey)) mutate({ suggestion, index, dismissed: false });
  }

  return { mutate, undo };
}

export function useDismissSuggestion() {
  const { mutate, undo } = useDismissal();
  return (suggestion: SuggestionDto, index: number) => {
    const toastId = toast("Suggestion dismissed", {
      duration: 7000,
      action: { label: "Undo", onClick: () => undo(suggestion, index) },
    });
    mutate({ suggestion, index, dismissed: true, toastId });
  };
}

/** Puts a merge request away whole, with one Undo for everything it needed. */
export function useDismissMergeRequest() {
  const { mutate, undo } = useDismissal();
  return ({ needs }: SuggestionGroup) => {
    // Back in the order they were listed, so each returns to its own place.
    const listed = [...needs].sort((a, b) => a.index - b.index);
    const toastId = toast("Suggestion dismissed", {
      duration: 7000,
      action: {
        label: "Undo",
        onClick: () => listed.forEach(({ suggestion, index }) => undo(suggestion, index)),
      },
    });
    for (const { suggestion, index } of listed.toReversed())
      mutate({ suggestion, index, dismissed: true, toastId });
  };
}

export function useStartSuggestion() {
  const { client, user } = useSession();
  const queryClient = useQueryClient();
  const queryKey = suggestionsKey(user.id);
  return useMutation({
    scope: suggestionScope(user.id),
    mutationFn: (suggestion: StartSuggestionRequest) =>
      client.startSuggestion({
        repoId: suggestion.repoId,
        number: suggestion.number,
        ...suggestionRef(suggestion),
        // Everything else on the merge request that the same task takes on.
        ...(suggestion.also?.length && { also: suggestion.also.map(suggestionRef) }),
        ...(suggestion.model && { model: suggestion.model }),
        ...(suggestion.effort && { effort: suggestion.effort }),
      }),
    onSuccess: async (task, { repoId, number }) => {
      // A poll already in flight could otherwise restore the suggestion.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<ListSuggestionsResponse>(
        queryKey,
        (data) =>
          data && {
            suggestions: data.suggestions.filter((s) => s.repoId !== repoId || s.number !== number),
          },
      );
      applyTaskChange(queryClient, { kind: "upsert", task });
      // Starting from GitLab can also add a project to the repository picker.
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
    },
    onError: () => {
      // A reviewer may have resolved or changed the feedback since the last check.
      void queryClient.invalidateQueries({ queryKey });
    },
  });
}

export function useSuggestionAutomation() {
  const { client, user, suggestionsAvailable } = useSession();
  const cache = useQueryClient();
  const queryKey = ["suggestion-automation", user.id];
  const query = useQuery({
    enabled: suggestionsAvailable !== false,
    queryKey,
    queryFn: () => client.suggestionAutomation(),
    retry: false,
  });
  const change = useMutation({
    mutationFn: (input: AutomationChange) => client.setSuggestionAutomation(input),
    onSuccess: async (data) => {
      await cache.cancelQueries({ queryKey });
      cache.setQueryData(queryKey, data);
    },
    onError: () => {
      toast.error("Could not save automatic task settings.");
      void cache.invalidateQueries({ queryKey });
    },
  });
  return { query, change };
}
