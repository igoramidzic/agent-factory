/** Tells what happens in a test chat while it goes on. Nothing of the chat waits for it or fails with it. */

import type { Moment } from "@af/chat-cases";
import type { Trial, TrialStore } from "./store";

export interface Story {
  /** Adds moments, or shows them as they are now. */
  show(...moments: Moment[]): void;
  /** Takes back what is not so any more. */
  drop(id: string): void;
  /** Waits until all of it is saved. */
  told(): Promise<void>;
}

/** For whoever does not look. */
export const UNTOLD: Story = { show: () => {}, drop: () => {}, told: async () => {} };

export function storyOf(
  store: Pick<TrialStore, "tell">,
  trial: Trial,
  failed: (error: unknown) => void,
): Story {
  /** As they were last shown, to save only what changed. */
  const shown = new Map<string, string>();
  let waiting = new Map<string, Moment | null>();
  let saving: Promise<void> | undefined;

  async function save() {
    while (waiting.size) {
      const next = waiting;
      waiting = new Map();
      try {
        await store.tell(trial, next);
      } catch (error) {
        failed(error);
      }
    }
    saving = undefined;
  }
  const put = (id: string, moment: Moment | null) => {
    waiting.set(id, moment);
    saving ??= save();
  };
  return {
    show(...moments) {
      for (const moment of moments) {
        const text = JSON.stringify(moment);
        if (shown.get(moment.id) === text) continue;
        shown.set(moment.id, text);
        put(moment.id, moment);
      }
    },
    drop(id) {
      if (shown.delete(id)) put(id, null);
    },
    told: async () => saving,
  };
}
