/** What each publish button says to the agent for the person. */
export const publicationPrompts = {
  commit: "Commit these changes with a clear message and push them.",
  git: "Push these changes to a new branch with a clear commit message.",
  github: "Open a pull request with these changes.",
  gitlab: "Open a merge request with these changes.",
};

/** What “Not now” says instead. */
export const publicationRefusals: typeof publicationPrompts = {
  commit: "Don’t commit and push these changes yet.",
  git: "Don’t push these changes yet.",
  github: "Don’t open a pull request yet.",
  gitlab: "Don’t open a merge request yet.",
};

/** With what the buttons used to say, for the chats that have it. */
export const publicationRequests: ReadonlySet<string> = new Set([
  ...Object.values(publicationPrompts),
  "Commit and push the current changes to the existing branch.",
  "Push the current changes to a new branch.",
  "Create a pull request for the current changes.",
  "Create a merge request for the current changes.",
]);
