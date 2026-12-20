import { useState } from "react";
import { draftKey, EMPTY_DRAFT, readDraft, saveDraft, type Draft } from "@/lib/drafts";
import { API_BASE_URL, useSession } from "@/lib/session";

export function useDraft(taskId?: string) {
  const { user } = useSession();
  const key = draftKey(API_BASE_URL, user.id, taskId);
  const [draft, setDraft] = useState(() => readDraft(key));

  // Write through immediately, including when a send finishes after navigation.
  function update(next: Draft) {
    saveDraft(key, next);
    setDraft(next);
  }

  return {
    ...draft,
    setIntent: (intent: NonNullable<Draft["intent"]>) => update({ ...draft, intent }),
    setModel: (choice: Pick<Draft, "model" | "effort" | "pinned">) =>
      update({ ...draft, ...choice }),
    setText: (text: string, conversation = false) =>
      update({ ...draft, text, ...(conversation && { conversation: !!text }) }),
    setRepo: (repo: Draft["repo"]) => update({ ...draft, repo }),
    clear: () => update(EMPTY_DRAFT),
  };
}
