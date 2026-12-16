import { listSuggestionsResponseSchema } from "@af/core/api-contract";
import type { QueryClient } from "@tanstack/react-query";
import { gitlabUnavailable } from "@/hooks/use-gitlab";
import { API_BASE_URL } from "@/lib/session";

const key = `agent-factory.suggestions:${API_BASE_URL}`;

export function readSuggestions(userId: string) {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (
      saved &&
      typeof saved === "object" &&
      "userId" in saved &&
      saved.userId === userId &&
      "data" in saved
    ) {
      return listSuggestionsResponseSchema.parse(saved.data);
    }
  } catch {
    // Storage may be disabled or the cached response from an older version.
  }
  return undefined;
}

export function clearSuggestions() {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Storage is optional.
  }
}

// Observe committed results, including dismissals, undo and starts. Cancelled
// fetches and optimistic edits must never overwrite the last good response.
export function persistSuggestions(client: QueryClient) {
  return client.getQueryCache().subscribe((event) => {
    const [name, userId] = event.query.queryKey as readonly unknown[];
    if (name !== "suggestions" || event.type !== "updated") return;
    if (event.action.type === "error" && gitlabUnavailable(event.action.error)) clearSuggestions();
    if (event.action.type !== "success") return;
    try {
      const data: unknown = event.action.data;
      sessionStorage.setItem(key, JSON.stringify({ userId, data }));
    } catch {
      clearSuggestions();
    }
  });
}
