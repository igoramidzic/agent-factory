import type {
  AutomationChange,
  ListSuggestionsResponse,
  StartSuggestionRequest,
  SuggestionDto,
} from "@af/core/api-contract";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { gitlabUnavailable } from "@/hooks/use-gitlab";
import { useSession } from "@/lib/session";

const suggestionsKey = (userId: string) => ["suggestions", userId];
const dismissalKey = (userId: string) => ["dismiss-suggestion", userId];
// Send rapid dismiss, undo and start clicks to the server in order.
const suggestionScope = (userId: string) => ({ id: `suggestions:${userId}` });
const REFRESH_MS = 120_000;

interface Dismissal {
  suggestion: SuggestionDto;
  index: number;
  dismissed: boolean;
  toastId?: string | number;
}

/** Only send the identifiers. Legacy comment suggestions have no kind. */
function suggestionRef(suggestion: StartSuggestionRequest) {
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

/** Check GitLab only while the task list is visible, well outside the task polling loop. */
export function useSuggestions() {
  const { client, user } = useSession();
  const query = useQuery({
    queryKey: suggestionsKey(user.id),
    queryFn: () => client.listSuggestions(),
    retry: false,
    staleTime: REFRESH_MS,
    refetchInterval: (query) => (gitlabUnavailable(query.state.error) ? false : REFRESH_MS),
  });
  // Keep the latest click visible even if a poll or an earlier write finishes first.
  const changes = useMutationState({
    filters: { mutationKey: dismissalKey(user.id), status: "pending" },
    select: (mutation) => mutation.state.variables as Dismissal,
  });
  return {
    data: query.data && changes.reduce(applyDismissal, query.data),
    error: query.error,
    isFetching: query.isFetching,
    refetch: query.refetch,
  };
}

export function useDismissSuggestion() {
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

  return (suggestion: SuggestionDto, index: number) => {
    const toastId = toast("Suggestion dismissed", {
      duration: 7000,
      action: { label: "Undo", onClick: () => undo(suggestion, index) },
    });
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
      }),
    onSuccess: async (_, { repoId, number }) => {
      // A poll already in flight could otherwise restore the suggestion.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<ListSuggestionsResponse>(
        queryKey,
        (data) =>
          data && {
            suggestions: data.suggestions.filter((s) => s.repoId !== repoId || s.number !== number),
          },
      );
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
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
  const { client, user } = useSession();
  const cache = useQueryClient();
  const queryKey = ["suggestion-automation", user.id];
  const query = useQuery({ queryKey, queryFn: () => client.suggestionAutomation(), retry: false });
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

export function useDiagnoseSuggestion() {
  const { client, user } = useSession();
  const cache = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (target: string) => client.diagnoseSuggestion(target),
    onSuccess: (report) => {
      if (report.reason === "eligible")
        void cache.invalidateQueries({ queryKey: suggestionsKey(user.id) });
    },
  });
}
