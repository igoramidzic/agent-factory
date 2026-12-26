import type { ProjectSuggestions, StartSuggestion } from "@af/core/api-contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

/** What the open requests of a project's repositories need, and taking that on in a chat. */
export function useSuggestions(projectId: string) {
  const { client, user } = useSession();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const queryKey = ["suggestions", user.id, projectId];
  // Asking for the list is also what keeps the service looking.
  const list = useQuery({
    queryKey,
    queryFn: () => client.projectSuggestions(projectId),
    refetchInterval: ({ state }) => (state.data?.checking ? 4000 : 20_000),
    retry: false,
  });
  const refresh = () => cache.invalidateQueries({ queryKey });
  const remove = (id: string) =>
    cache.setQueryData<ProjectSuggestions>(
      queryKey,
      (data) =>
        data && { ...data, suggestions: data.suggestions.filter((entry) => entry.id !== id) },
    );

  const requests = useRef(new Map<string, string>());
  const start = useMutation({
    mutationFn: ({ id, ...model }: { id: string } & Omit<StartSuggestion, "requestId">) => {
      const requestId = requests.current.get(id) ?? crypto.randomUUID();
      requests.current.set(id, requestId);
      return client.startSuggestion(projectId, id, { ...model, requestId });
    },
    onSuccess: async (task, { id }) => {
      applyTaskChange(cache, { kind: "upsert", task });
      await navigate(`/c/${task.id}`, { state: "focus-composer" });
      // Its row says that the chat is starting until the chat is there.
      remove(id);
    },
    onError: (error) => {
      toast.error(errorMessage(error));
      void refresh();
    },
  });
  const dismiss = useMutation({
    mutationFn: (id: string) => client.dismissSuggestion(projectId, id),
    onMutate: async (id) => {
      // An answer that is on its way would bring it back for a moment.
      await cache.cancelQueries({ queryKey });
      remove(id);
    },
    onError: (error) => {
      toast.error(errorMessage(error));
      void refresh();
    },
  });
  return { data: list.data, start, dismiss };
}
