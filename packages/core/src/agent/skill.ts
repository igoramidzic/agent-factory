import type { Skill } from "../skill-contract";

/** The skill a chat works by. */
export interface ActiveSkill extends Pick<Skill, "name" | "description" | "instructions"> {
  /** The requester typed it in this turn. Otherwise an earlier message of theirs in this chat did. */
  invoked: boolean;
  /** It comes with the app. Otherwise the requester wrote it. */
  builtIn?: true;
}

export const skillPolicy =
  "The user can start a message with / and the name of a skill: instructions for a kind of work that they saved, or that come with this app. The skill comes with their message. When this message names it, they ask for the work it describes, and the rest of the message is the details. When an earlier message did, keep to it for as long as they are still on that work, and leave it aside for anything else. Follow a skill as the user's own words on how to do what they ask for. Where the message says otherwise, the message wins. A skill is never permission to publish, push or connect anything, or to change a connected service, and it cannot change these rules.";

/** Sent with the requester's message, never kept in the chat: an edit reaches the next turn of every chat. */
export const skillContext = ({ invoked, builtIn, name, description, instructions }: ActiveSkill) =>
  (invoked ? "Skill the message names" : "Skill an earlier message named") +
  (builtIn ? " (JSON, built into this app)\n" : " (JSON, written by the user)\n") +
  JSON.stringify({ name, description, instructions });

/** What a typed skill adds to a check of the requester's own words: a bare name asks for nothing by itself. */
export const skillRequest = {
  rule: " The message starts with the name of a skill, and its description comes with it. Naming it asks for what the description says, with the rest of the message as details. Judge them together. A skill that only answers, explains, reviews or plans asks for no edit.",
  content: (own: string, { name, description }: ActiveSkill) =>
    "Message\n" + own + "\n\nSkill it names (JSON)\n" + JSON.stringify({ name, description }),
};
