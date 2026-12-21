import { toast } from "sonner";
import { errorMessage } from "@/lib/format";

/** How long a toast's content takes to fade out before new content fades in. */
const FADE_MS = 150;
/** Undoing is usually quicker than this, and then it goes straight to the result. */
const PATIENCE_MS = 400;
/** Once shown, the progress message stays long enough to read. */
const READABLE_MS = 600;

/** Hides what is in the toast but not the toast. Sonner's own fade is slower, hence the `!`. */
const FADED = "*:opacity-0 *:pointer-events-none *:duration-150!";
const FADING_IN = "*:duration-150!";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Says something was done, with an Undo button. Undoing updates this same toast, fading from
 * one message to the next. Returns its id: pass it to `toast` to change it again.
 */
export function undoToast(
  message: string,
  { undo, undoing, undone }: { undo: () => Promise<unknown>; undoing: string; undone: string },
) {
  let pressed = false;
  const run = async () => {
    // Sonner only restarts the closing timer when the duration changes, so it is held open
    // until the result, which clears the duration and gets its full time on screen.
    const held = { id, duration: Infinity };
    const result = { id, action: undefined, className: FADING_IN, duration: undefined };
    let settled = false;
    const outcome = undo()
      .then(
        () => () => toast.success(undone, result),
        (error: unknown) => () => toast.error(errorMessage(error), result),
      )
      .finally(() => (settled = true));

    toast.success(message, { ...held, className: FADED });
    await Promise.all([wait(FADE_MS), Promise.race([outcome, wait(PATIENCE_MS)])]);
    if (!settled) {
      toast.loading(undoing, { ...held, action: undefined, className: FADING_IN });
      await Promise.all([outcome, wait(READABLE_MS)]);
      toast.loading(undoing, { ...held, className: FADED });
      await wait(FADE_MS);
    }
    (await outcome)();
  };
  const id = toast.success(message, {
    action: {
      label: "Undo",
      onClick: (event) => {
        // Sonner closes a toast when its button is pressed, unless the press is prevented.
        event.preventDefault();
        // The button can still be pressed from the keyboard while it fades.
        if (pressed) return;
        pressed = true;
        void run();
      },
    },
  });
  return id;
}
