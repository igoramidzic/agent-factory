import { z } from "zod";
import type { PluginAction, SkillDraft } from "./api-contract";

/**
 * Something an agent wants to do outside the chat: send a reply, change Jira, save a skill. It
 * shows it as part of what it says, and does it in a later turn, once the requester says so.
 */
export type Proposed =
  | PluginAction["write"]
  | ({ action: "skill" } & Pick<SkillDraft, "name" | "description" | "instructions" | "revision">);

/** The button under a proposal. Choosing it sends the message, as if the requester typed it. */
export const proposalOfferSchema = z.object({ label: z.string(), message: z.string() });
export type ProposalOffer = z.infer<typeof proposalOfferSchema>;

/** A proposal that waited for something, and can be done from now on. */
export const readyProposalSchema = z.object({
  /** What the agent says of it in the chat, in Markdown. */
  text: z.string(),
  offer: proposalOfferSchema,
});

/**
 * A link or footnote definition, which Markdown leaves out of what it shows. People agree to what
 * they see, so text with one is shown as it was written.
 */
const HIDDEN = /^\s*(?:[>*+-]\s*|\d+[.)]\s*)*\[[^\]]+\]:/m;
export const hidesText = (text: string) => HIDDEN.test(text);

/** Marks exactly what would be sent or saved, apart from what the agent says about it. */
export function quotedText(text: string) {
  if (hidesText(text)) {
    const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(longest + 1);
    text = [fence, text, fence].join("\n");
  }
  return text
    .split("\n")
    .map((line) => ("> " + line).trimEnd())
    .join("\n");
}

type Reply = Extract<Proposed, { action: "reply" }>;

/** Names come from the code host. None of them may turn into Markdown. */
function commentOf({ to }: Reply) {
  const author = to.author?.replace(/[\\`*_{}[\]<>()#+!|~]/g, "\\$&");
  const comment = author ? author + "’s comment" : "the comment";
  return to.url ? `[${comment}](<${to.url}>)` : comment;
}

const assignee = (id: string | null | undefined) =>
  id === undefined ? "" : "Assignee: " + (id ?? "nobody");
const parts = (...all: (string | undefined)[]) => all.filter(Boolean).join("\n\n");

/** What the agent says to propose it. `pushed`: it tells of a change that had to be pushed first. */
export function proposalText(proposed: Proposed, pushed = false): string {
  switch (proposed.action) {
    case "reply":
      return `${pushed ? "Now that this is pushed, I’d" : "I’d"} reply to ${commentOf(proposed)}:\n\n${quotedText(proposed.body)}`;
    case "comment":
      return `I’d add this comment to ${proposed.issue}:\n\n${quotedText(proposed.body)}`;
    case "transition":
      return `I’d move ${proposed.issue} to “${proposed.transitionName}”.`;
    case "create":
      return `I’d create this issue in ${proposed.project}:\n\n${quotedText(
        parts(
          `**${proposed.summary}**`,
          proposed.description,
          [`Type: ${proposed.issueType}`, assignee(proposed.assignee)].filter(Boolean).join("\n"),
        ),
      )}`;
    case "update":
      return `I’d change ${proposed.issue} to this:\n\n${quotedText(
        parts(
          proposed.summary && `**${proposed.summary}**`,
          proposed.description,
          assignee(proposed.assignee),
        ),
      )}`;
    case "skill":
      return `${proposed.revision ? "This is the new version of" : "This is the skill,"} \`/${proposed.name}\`:\n\n${quotedText(
        parts(`*${proposed.description}*`, proposed.instructions),
      )}`;
  }
}

/** Said in place of a reply that would tell of a change nobody can see yet. */
export const waitingText = (reply: Reply) =>
  `Once this is pushed, I’ll show you a reply to ${commentOf(reply)}.`;

/** What it is, in the app's own words. It never repeats text from anywhere else. */
export function proposalName({ action }: Pick<Proposed, "action">): string {
  return {
    reply: "a reply to a code review comment",
    comment: "a comment on a Jira issue",
    transition: "moving a Jira issue to another status",
    create: "creating a Jira issue",
    update: "changing a Jira issue",
    skill: "saving a skill for the user",
  }[action];
}

/** The message counts as the requester's own words, so it holds none from another system. */
export function proposalOffer(all: Proposed[]): ProposalOffer | undefined {
  const [first] = all;
  if (!first) return;
  if (all.length > 1) {
    const replies = all.filter(({ action }) => action === "reply").length;
    if (replies === all.length) return { label: "Send now", message: "Send the replies." };
    return {
      label: "Do it now",
      message: replies
        ? `Send the ${replies > 1 ? "replies" : "reply"} and make the changes in Jira.`
        : "Make these changes in Jira.",
    };
  }
  switch (first.action) {
    case "reply":
      return { label: "Send now", message: "Send the reply." };
    case "comment":
      return { label: "Send now", message: `Add the comment to ${first.issue}.` };
    case "transition":
      return { label: "Move now", message: `Move ${first.issue} as you suggest.` };
    case "create":
      return { label: "Create now", message: `Create the issue in ${first.project}.` };
    case "update":
      return { label: "Update now", message: `Make the change to ${first.issue}.` };
    case "skill":
      return { label: "Save now", message: "Save the skill." };
  }
}
