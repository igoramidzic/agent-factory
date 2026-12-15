/** What each pipeline step is called on screen. */
export const STEP_LABEL: Record<string, string> = {
  resolve: "Finding the repository",
  workspace: "Preparing the sandbox",
  implement: "Writing the change",
  verify: "Running checks",
  review: "Reviewing",
  publish: "Opening the merge request",
};
