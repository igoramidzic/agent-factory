import type { PluginAction } from "./api-contract";

/** What the button under a draft says in the chat for the person who chose it. */
export function confirmedText({ write }: Pick<PluginAction, "write">): string {
  switch (write.action) {
    case "reply":
      return write.to.author ? `Send the reply to ${write.to.author}.` : "Send the reply.";
    case "comment":
      return `Add the comment to ${write.issue}.`;
    case "transition":
      return `Move ${write.issue} to ${write.transitionName}.`;
    case "create":
      return `Create the issue in ${write.project}.`;
    case "update":
      return `Update ${write.issue}.`;
  }
}

/**
 * What came of it, for the agent to know when the chat goes on. The app tells it: as the agent's
 * own words it would be a claim about something the agent never did.
 */
export function confirmedOutcome({ plugin, site, status, write, result }: PluginAction): string {
  const host = site === "demo" ? "the Jira demo board" : HOSTS[plugin];
  const came =
    status === "completed"
      ? `The app sent your draft to ${host}, exactly as drafted, and it was accepted${result?.url ? `: ${result.url}` : "."}`
      : status === "rejected"
        ? `The app tried to send your draft, but ${host} refused it. Nothing was changed there.`
        : `The app sent your draft, but got no clear answer. It is not certain whether it reached ${host}. Check there before drafting it again.`;
  const said =
    "body" in write && write.body ? `\nThe draft: ${JSON.stringify(clip(write.body))}` : "";
  return appNote(came + said);
}

/** What the app itself did with a message, apart from what the person says in it. */
export const appNote = (text: string) =>
  "Note from the app, which acted when the button under your draft was pressed. The user did not type this.\n" +
  text;

const HOSTS = { jira: "Jira", github: "GitHub", gitlab: "GitLab" } satisfies Record<
  PluginAction["plugin"],
  string
>;
/** Enough to tell two drafts apart. The whole text is where the agent drafted it. */
const clip = (text: string) => (text.length > 200 ? text.slice(0, 200) + "…" : text);
