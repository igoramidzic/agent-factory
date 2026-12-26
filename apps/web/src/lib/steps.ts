/** What the steps of a task from before chats are called on screen. */
export const STEP_LABEL: Record<string, string> = {
  container: "Starting a box",
  resolve: "Checking the repository",
  workspace: "Setting up the sandbox",
  setup: "Installing dependencies",
  implement: "Writing the change",
  verify: "Running checks",
  review: "Reviewing",
  publish: "Opening the merge request",
};

/** Steps that got a task ready to work, before the author started writing. */
export const SETUP_STEPS: ReadonlySet<string> = new Set([
  "container",
  "resolve",
  "workspace",
  "setup",
]);
