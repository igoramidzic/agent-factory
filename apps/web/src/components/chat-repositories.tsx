import type { AgentFactoryClient } from "@af/client/browser";
import { selectedRef, type SelectedRepo } from "@/lib/drafts";

export async function resolveRepositories(client: AgentFactoryClient, selected: SelectedRepo[]) {
  // Discovery isn't a stable reference. Register only explicit selections, then
  // recheck saved names against a fresh catalog before starting the chat.
  const additions = await Promise.all(
    selected.map(async (entry) => {
      if (entry.ref) return undefined;
      if (entry.provider === "github") return client.addGitHubRepo(entry.slug);
      await client.setGitLabRepo(entry.slug, true);
      return undefined;
    }),
  );
  const current = await client.catalog();
  const refs = selected.map((entry, i) => {
    const ref = additions[i] ?? selectedRef(entry, current);
    if (!ref) throw new Error(entry.slug + " is unavailable. Choose a repository again.");
    return ref;
  });
  return { current, refs };
}

export const chatPickerContentClass =
  "flex max-h-(--radix-popover-content-available-height) w-[min(28rem,var(--radix-popover-content-available-width))] flex-col gap-0 overflow-hidden p-0";
