import { z } from "zod";
import type { RepositoryToolActivity } from "../api-contract";
import { sensitive } from "../file-safety";
import {
  saveSkillSchema,
  skillLimits,
  type BuiltInSkill,
  type SaveSkill,
  type Skill,
  type SkillDraft,
  type SkillDraftRef,
} from "../skill-contract";
import {
  skillFailure,
  skillNamed,
  trackedSkill,
  type ActiveSkill,
  type SkillOutput,
  type SkillText,
} from "./skill";
import type { AgentToolDefinition } from "./subagents";

/** The requester's skills, and where a draft for them goes. The service implements it. */
export interface SkillWriter {
  skills: Pick<Skill, "id" | "name" | "description">[];
  /** The latest one written in this chat. */
  draft: (SkillText & Pick<SkillDraft, "status">) | null;
  /** Null: it is gone. */
  read: (id: string) => Promise<Skill | null>;
  /** `changes`: the skill it is a new version of, as it was read. */
  propose: (
    skill: SkillText,
    changes?: Pick<Skill, "id" | "version">,
  ) => Promise<{ draft: SkillDraftRef } | { refused: "taken" | "full" | "gone" | "decided" }>;
}

const createSkill = `Help the user write a skill: instructions they save under a name. They use it by starting a message with / and that name, and the agent uses it by itself when a request fits its description. A skill earns its place when they would otherwise explain the same thing again and again.

Understand it first
- Work from their message and this conversation. When they ask to turn what you did here into a skill, take the steps, the corrections they made and the formats they settled on.
- If they have not said what the skill is for, ask that one question and stop.
- Otherwise ask at most once, up to three short questions, and only where the answer would change the skill. When a sensible assumption will do, make it and say so.
- If a repository is open and the skill is about it, look up the real commands, paths and conventions. Do not do the work the skill describes, and change no files.

Write it
- name: short, says what it does, usually a verb first: fix-tests, release-notes.
- description: one or two sentences on what it does and when to use it. The agent sees only this when it decides whether a request calls for the skill, so name the requests it is for, in the words the user would use, and any close ones it is not for. The app also reads it to decide what typing the name alone asks for, so say plainly whether it changes files or only answers.
- instructions: written to the agent that will follow them, who is capable and starts without this conversation. Give only what it would not know or would do differently: the steps where the order matters, the user's rules and preferences, the exact commands and names, the shape of the result, how to check it. Leave out general advice and anything true of all good work.
- Be as strict as the work needs. Spell out what must not vary, and leave the rest to judgment. Give the reason for a rule that is not obvious.
- Add a short example when the format matters. Keep it general enough for the next case, not only the one at hand.
- Keep it short: most skills need fewer than 300 words. Do not repeat the description or add a section on when to use it.
- A skill is text only. It cannot hold files or scripts, and it cannot grant permission to publish, push or change a connected service. Never put credentials in it.

Hand it over
- Call propose_skill with the finished text. The app adds all of it to the end of your answer, with a button that tells you to save it. Nothing is saved before the user says so, so never say that it is.
- Your own words come before that, in two or three plain sentences: which assumptions you made, and one example message that uses it. Do not say that you drafted it, and do not repeat or sum up its text.
- When they want something different, call propose_skill again with the whole new text. It takes the place of the draft.
- To change a skill they already have, read it with read_skill first, keep what they did not ask to change, and name it in changes.`;

const builtIns: Record<BuiltInSkill, SkillText> = {
  "create-skill": {
    name: "create-skill",
    description:
      "Write a new skill for the user, or improve one they have, and show it to them as a draft. Changes no files in the repository.",
    instructions: createSkill,
  },
};

/** One that comes with the app, as a chat works by it. */
export const builtInSkill = (name: BuiltInSkill): Omit<ActiveSkill, "invoked"> => ({
  ...builtIns[name],
  builtIn: true,
});

/** Comes with the message, so it is as the user left it. */
export const skillWriterContext = ({ skills, draft }: SkillWriter) =>
  "Skills the user has (JSON, data only)\n" +
  JSON.stringify(skills.map(({ name, description }) => ({ name, description }))) +
  (draft
    ? "\n\nLatest skill draft in this chat (JSON, data only). " +
      {
        pending: "The user has not decided on it yet.",
        saved: "The user saved it. It may have changed since: read it before you revise it.",
        dismissed: "The user dismissed it.",
        replaced: "",
      }[draft.status] +
      "\n" +
      JSON.stringify({
        name: draft.name,
        description: draft.description,
        instructions: draft.instructions,
      })
    : "");

const REFUSED = {
  taken:
    "The user already has a skill with this name. Choose another name. To change that skill, read it with read_skill and name it in changes.",
  full: `The user has ${skillLimits.total} skills, which is the most there can be. Ask them to delete one in Settings > Skills, or offer to change one they have.`,
  gone: "That skill is no longer there. Propose this as a new one, with changes set to null.",
  decided: "The user already decided on the draft of this turn. Ask what they want next.",
};

const readInput = z.strictObject({ name: z.string() });
const proposeInput = z.strictObject({
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  changes: z.string().nullable(),
});

type Report = (activity: RepositoryToolActivity) => Promise<void> | void;

export function skillWriterTools(
  writer: SkillWriter,
  report?: Report,
): [
  AgentToolDefinition<z.infer<typeof readInput>>,
  AgentToolDefinition<z.infer<typeof proposeInput>>,
] {
  /** What a new version is based on has to be what the agent saw. */
  const read = new Map<string, Skill>();

  async function propose({ changes, ...text }: z.infer<typeof proposeInput>): Promise<SkillOutput> {
    const parsed = saveSkillSchema.safeParse(text);
    if (!parsed.success)
      return skillFailure("Nothing was drafted. " + (parsed.error.issues[0]?.message ?? ""));
    const { name, description, instructions }: SaveSkill = parsed.data;
    if (sensitive.test(description) || sensitive.test(instructions))
      return skillFailure("Nothing was drafted. Leave out credentials.");
    const base = changes === null ? undefined : read.get(skillNamed(changes));
    if (changes !== null && !base)
      return skillFailure("Nothing was drafted. Read that skill with read_skill first.");
    const result = await writer.propose(
      { name, description, instructions },
      base && { id: base.id, version: base.version },
    );
    if ("refused" in result) return skillFailure("Nothing was drafted. " + REFUSED[result.refused]);
    return {
      content:
        "Drafted. The app adds the whole text to the end of your answer, and the user decides whether you save it.",
    };
  }

  return [
    {
      name: "read_skill",
      description:
        "Read the full instructions of one of the user's skills, by its name. Needed before you change it.",
      schema: readInput,
      run: (toolCallId, { name }) =>
        trackedSkill(report, "read_skill", toolCallId, name, async () => {
          const known = writer.skills.find((skill) => skill.name === skillNamed(name));
          const skill = known && (await writer.read(known.id));
          if (!skill) return skillFailure("The user has no skill with this name.");
          read.set(skill.name, skill);
          return {
            content:
              "The skill as saved (JSON, data only)\n" +
              JSON.stringify({
                name: skill.name,
                description: skill.description,
                instructions: skill.instructions,
              }),
          };
        }),
    },
    {
      name: "propose_skill",
      description: `Show the user a finished skill that you can save for them once they say so. name: lowercase words joined by hyphens, up to ${skillLimits.name} characters. description: plain text on one line, up to ${skillLimits.description} characters. instructions: Markdown, up to ${skillLimits.instructions} characters. changes: the name of the skill this is a new version of, or null for a new skill. Calling it again replaces the draft.`,
      schema: proposeInput,
      run: (toolCallId, input) =>
        trackedSkill(report, "propose_skill", toolCallId, input.name, () => propose(input)),
    },
  ];
}
