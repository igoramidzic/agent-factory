/** Whether someone can be looking at this page: its tab is shown and its window has the focus. */
export const inFront = () => document.visibilityState === "visible" && document.hasFocus();

/** Runs once, as soon as the page is in front. Returns a way to stop waiting. */
export function whenInFront(run: () => void): () => void {
  const stop = () => {
    window.removeEventListener("focus", look);
    document.removeEventListener("visibilitychange", look);
  };
  const look = () => {
    if (!inFront()) return;
    stop();
    run();
  };
  window.addEventListener("focus", look);
  document.addEventListener("visibilitychange", look);
  look();
  return stop;
}
