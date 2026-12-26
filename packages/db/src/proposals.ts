import {
  type JiraProposals,
  proposalOffer,
  proposalText,
  type Proposed,
  type RequestReplies,
} from "@af/core";
import type { Db } from "./db";
import { saveProposals } from "./plugin-actions";
import { SkillDrafts } from "./skill-drafts";

// What a turn proposed and its requester has yet to agree to.

/**
 * Keeps what a finished turn proposed, and says it at the end of its answer: the requester
 * reads it in the chat like anything else, and the agent does it once they say so.
 */
export async function propose(
  db: Db,
  taskId: string,
  turn: number,
  { jira, replies }: { jira?: JiraProposals | undefined; replies?: RequestReplies | undefined },
) {
  const shown: Proposed[] = [];
  if (jira?.writes.length) {
    await saveProposals(db, taskId, turn, { ...jira, plugin: "jira" });
    shown.push(...jira.writes);
  }
  if (replies?.writes.length) {
    const { provider, site, writes } = replies;
    // A code host is reached with the requester's own sign-in, whichever it is by then.
    await saveProposals(db, taskId, turn, {
      plugin: provider,
      connectionId: provider,
      site,
      writes,
    });
    shown.push(...writes);
  }
  const skill = (await new SkillDrafts(db).latest(taskId, turn)) ?? undefined;
  if (skill) shown.push({ action: "skill", ...skill });
  return { text: shown.map(proposalText).join("\n\n"), offer: proposalOffer(shown) };
}
