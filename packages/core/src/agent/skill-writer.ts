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
import type { ToolOutput } from "./loop";
import type { ActiveSkill } from "./skill";
import type { AgentToolDefinition } from "./subagents";

type SkillText = Pick<Skill, "name" | "description" | "instructions">;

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

const createSkill = `Help the user write a skill: instructions they save under a name, and use by starting a message with / and that name. A skill earns its place when they would otherwise explain the same thing again and again.

Understand it first
- Work from their message and this conversation. When they ask to turn what you did here into a skill, take the steps, the corrections they made and the formats they settled on.
- If they have not said what the skill is for, ask that one question and stop.
- Otherwise ask at most once, up to three short questions, and only where the answer would change the skill. When a sensible assumption will do, make it and say so.
- If a repository is open and the skill is about it, look up the real commands, paths and conventions. Do not do the work the skill describes, and change no files.

Write it
- name: short, says what it does, usually a verb first: fix-tests, release-notes.
- description: one or two sentences on what it does and when to use it. The app reads it to decide what typing the name alone asks for, so say plainly whether it changes files or only answers.
- instructions: written to the agent that will follow them, who is capable and starts without this conversation. Give only what it would not know or would do differently: the steps where the order matters, the user's rules and preferences, the exact commands and names, the shape of the result, how to check it. Leave out general advice and anything true of all good work.
- Be as strict as the work needs. Spell out what must not vary, and leave the rest to judgment. Give the reason for a rule that is not obvious.
- Add a short example when the format matters. Keep it general enough for the next case, not only the one at hand.
- Keep it short: most skills need fewer than 300 words. Do not repeat the description or add a section on when to use it.
- A skill is text only. It cannot hold files or scripts, and it cannot grant permission to publish, push or change a connected service. Never put credentials in it.

Hand it over
- Call propose_skill with the finished text. It shows the user a card with everything in it, where they can edit, save or dismiss it. Only they can save it, so never say that it is saved.
- Do not repeat the text in your answer. In two or three sentences, say what it does and which assumptions you made, and give one example message that uses it.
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
type Output = ToolOutput & { skillDraft?: SkillDraftRef };

export function skillWriterTools(
  writer: SkillWriter,
  report?: Report,
): [
  AgentToolDefinition<z.infer<typeof readInput>>,
  AgentToolDefinition<z.infer<typeof proposeInput>>,
] {
  /** What a new version is based on has to be what the agent saw. */
  const read = new Map<string, Skill>();
  const named = (name: string) => name.trim().replace(/^\//, "").toLowerCase();
  const failed = (content: string): Output => ({ content, isError: true });

  async function run(
    tool: "read_skill" | "propose_skill",
    toolCallId: string,
    summary: string,
    work: () => Promise<Output>,
  ): Promise<ToolOutput> {
    const base = { tool, toolCallId: toolCallId.slice(0, 200) || tool, summary };
    const started = Date.now();
    await report?.({ ...base, phase: "started" });
    const { content, isError, skillDraft } = await work().catch(() =>
      failed("Skills could not be reached. Tell the user, and that they can try again."),
    );
    await report?.({
      ...base,
      phase: "finished",
      durationMs: Math.max(0, Date.now() - started),
      isError: !!isError,
      ...(isError && { error: content.split(". ")[0]!.slice(0, 300) }),
      ...(skillDraft && { skillDraft }),
    });
    return { content, ...(isError && { isError }) };
  }

  async function propose({ changes, ...text }: z.infer<typeof proposeInput>): Promise<Output> {
    const parsed = saveSkillSchema.safeParse(text);
    if (!parsed.success)
      return failed("Nothing was drafted. " + (parsed.error.issues[0]?.message ?? ""));
    const { name, description, instructions }: SaveSkill = parsed.data;
    if (sensitive.test(description) || sensitive.test(instructions))
      return failed("Nothing was drafted. Leave out credentials.");
    const base = changes === null ? undefined : read.get(named(changes));
    if (changes !== null && !base)
      return failed("Nothing was drafted. Read that skill with read_skill first.");
    const result = await writer.propose(
      { name, description, instructions },
      base && { id: base.id, version: base.version },
    );
    if ("refused" in result) return failed("Nothing was drafted. " + REFUSED[result.refused]);
    return {
      content:
        "Drafted. The user sees the whole text on a card under your answer and decides whether to save it.",
      skillDraft: result.draft,
    };
  }

  return [
    {
      name: "read_skill",
      description:
        "Read the full instructions of one of the user's skills, by its name. Needed before you change it.",
      schema: readInput,
      run: (toolCallId, { name }) =>
        run("read_skill", toolCallId, named(name).slice(0, 100), async () => {
          const known = writer.skills.find((skill) => skill.name === named(name));
          const skill = known && (await writer.read(known.id));
          if (!skill) return failed("The user has no skill with this name.");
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
      description: `Show the user a finished skill to save. name: lowercase words joined by hyphens, up to ${skillLimits.name} characters. description: plain text on one line, up to ${skillLimits.description} characters. instructions: Markdown, up to ${skillLimits.instructions} characters. changes: the name of the skill this is a new version of, or null for a new skill. Calling it again replaces the draft.`,
      schema: proposeInput,
      run: (toolCallId, input) =>
        run("propose_skill", toolCallId, named(input.name).slice(0, 100), () => propose(input)),
    },
  ];
}
