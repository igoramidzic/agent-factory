import { z } from "zod";
import type { AgentTool } from "./loop";
import { section } from "./section";
import type { Progress } from "./turn";

export const connectTool = "connect_gitlab";

export const gitlabDisconnected = section(
  "GitLab",
  `The user's GitLab account is not connected. With it you could find their repositories there, read and change the code, and open merge requests. When a request needs one of these, call ${connectTool} and say in one short sentence that they can connect it below, and that you go on from there. Do first what you can do without it.`,
  "Connecting it would not let you look up issues, pipelines or merge requests that were opened elsewhere. Say so when you are asked for those, and do not offer it for them.",
  "If they do not want to connect it, go on without it and offer it again only when they ask for something there. Otherwise do not bring it up.",
);

/** Only the user can connect their account. This shows them the button for it. */
export const connectGitLabTool = (progress: Progress): AgentTool => ({
  name: connectTool,
  description:
    "Show the user a button under your reply that connects their GitLab account. Only for a request that needs their repositories there.",
  schema: z.strictObject({}),
  run() {
    progress.connect = "gitlab";
    return Promise.resolve({ content: "The button appears under your reply." });
  },
});
