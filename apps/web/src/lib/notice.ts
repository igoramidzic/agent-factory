import { toast } from "sonner";
import { errorMessage } from "@/lib/format";

/** The notices on screen, by what they are about. */
const shown = new Map<string, string | number>();

/**
 * Says how something went. Another about the same thing, or with the same words, updates the
 * one on screen and gives it its full time again, instead of stacking up.
 */
function notify(type: "success" | "error", message: string, about = message) {
  const open = shown.get(about);
  const id = toast.getToasts().some((entry) => entry.id === open) ? open : undefined;
  const gone = () => void shown.delete(about);
  shown.set(about, toast[type](message, { id, onDismiss: gone, onAutoClose: gone }));
}

export const notice = {
  success: (message: string, about?: string) => notify("success", message, about),
  error: (message: string, about?: string) => notify("error", message, about),
  /** For a request that failed. */
  failure: (error: unknown) => notify("error", errorMessage(error)),
};
