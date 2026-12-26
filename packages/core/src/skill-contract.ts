/** Skills: instructions a person saves under a name and calls up in chat, shared by the service and its clients. */

import { z } from "zod";

export const skillLimits = { name: 48, description: 300, instructions: 16_000, total: 30 };

/** What the chat box already does with a slash. A skill cannot take one of these names. */
export const chatCommands = [
  "archive",
  "changes",
  "copy-link",
  "model",
  "new",
  "share",
  "side-chat",
  "stop",
] as const;
export type ChatCommand = (typeof chatCommands)[number];
/** Names kept for what skills are likely to need themselves, and for the terminal's own commands. */
const reserved: readonly string[] = [
  ...chatCommands,
  "cancel",
  "create-skill",
  "exit",
  "help",
  "list",
  "open",
  "quit",
  "repos",
  "skills",
  "status",
  "tasks",
];

const NAME = "[a-z0-9]+(?:-[a-z0-9]+)*";
export const skillNameSchema = z
  .string()
  .trim()
  .min(1, "Name the skill.")
  .max(skillLimits.name, `Keep the name under ${skillLimits.name} characters.`)
  .regex(
    new RegExp(`^${NAME}$`),
    "Use lowercase letters, numbers and single hyphens, such as fix-tests.",
  )
  .refine((name) => !reserved.includes(name), "This name is already a command. Choose another.");

/** One line of plain text. */
export const skillDescriptionSchema = z
  .string()
  .transform((text) => text.replace(/\s+/g, " ").trim())
  .pipe(
    z
      .string()
      .min(1, "Say what the skill does and when to use it.")
      .max(
        skillLimits.description,
        `Keep the description under ${skillLimits.description} characters.`,
      )
      .regex(
        /^(?:[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|[\u200c\u200d])+$/u,
        "Use plain text without hidden characters.",
      ),
  );

/**
 * Pasted text can carry instructions nobody sees. The two joiners stay: emoji and some
 * languages need them.
 */
export const skillInstructionsSchema = z
  .string()
  .transform((text) => text.replace(/\r\n?/g, "\n").trim())
  .pipe(
    z
      .string()
      .min(1, "Write the instructions.")
      .max(
        skillLimits.instructions,
        `Keep the instructions under ${skillLimits.instructions.toLocaleString("en-US")} characters.`,
      )
      .regex(
        /^(?:[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|[\n\t\u200c\u200d])+$/u,
        "The instructions contain hidden characters. Paste them as plain text.",
      ),
  );

/** A skill as lists show it. */
export const skillSummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  /** The agent may use it where it fits. Otherwise only once a message names it. */
  automatic: z.boolean(),
  /** Goes up with every edit. */
  version: z.int().positive(),
  /** The turns that used it, whoever chose it. */
  uses: z.int().nonnegative(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SkillSummary = z.infer<typeof skillSummarySchema>;
export const skillSchema = skillSummarySchema.extend({ instructions: z.string() });
export type Skill = z.infer<typeof skillSchema>;

const values = {
  name: skillNameSchema,
  description: skillDescriptionSchema,
  instructions: skillInstructionsSchema,
};
/** Left out, an edit keeps what is set, and a new skill is automatic. */
const automatic = z.boolean().optional();
/** With `id` and the `version` it was read at, an edit. Without them, a new skill. */
export const saveSkillSchema = z.union([
  z.strictObject({ ...values, automatic, id: z.uuid(), version: z.int().positive() }),
  z.strictObject({ ...values, automatic }),
]);
export type SaveSkill = z.infer<typeof saveSkillSchema>;
export type SaveSkillInput = z.input<typeof saveSkillSchema>;

const command = new RegExp(`^\\s*/(${NAME})(?=\\s|$)`);

/**
 * The skill a message may start with, as in "/fix-tests in billing". Only the start counts, and
 * a path such as /usr/bin is no name. Whether the person has such a skill is for the caller.
 */
export function skillCommand(text: string): string | undefined {
  return command.exec(text)?.[1];
}

/** Skills that come with the app. Everyone has them, and nobody can take their names. */
export const builtInSkills = [
  {
    name: "create-skill",
    label: "Write a skill with the agent",
    /** What it does, for someone who opens it. */
    about:
      "Describe work you often ask for, and the agent writes a skill for it: a name, a description and instructions. You see the whole draft and can edit it before you save it. It can also turn the current chat into a skill, or change one you have.",
    /** Stands in the message box until there is more than the name. */
    hint: "Describe the skill you want",
  },
] as const;
export type BuiltInSkill = (typeof builtInSkills)[number]["name"];
export const isBuiltInSkill = (name: string | undefined): name is BuiltInSkill =>
  builtInSkills.some((skill) => skill.name === name);

/** A skill the agent wrote in a chat, for the person to save. */
export const skillDraftSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  /** `replaced`: the agent wrote a newer draft in the same chat. */
  status: z.enum(["pending", "saved", "dismissed", "replaced"]),
  /** Saving it changes a skill the person has, or did. */
  revision: z.boolean(),
});
export type SkillDraft = z.infer<typeof skillDraftSchema>;

/** On the event of the call that wrote a draft. The text is read apart, by its owner only. */
export const skillDraftRefSchema = z.object({ id: z.uuid(), name: z.string() });
export type SkillDraftRef = z.infer<typeof skillDraftRefSchema>;

/** Saving sends the text as the person saw or edited it. */
export const skillDraftDecisionSchema = z.discriminatedUnion("decision", [
  z.strictObject({ id: z.uuid(), decision: z.literal("save"), skill: z.strictObject(values) }),
  z.strictObject({ id: z.uuid(), decision: z.literal("dismiss") }),
]);
export type SkillDraftDecision = z.infer<typeof skillDraftDecisionSchema>;
export type SkillDraftDecisionInput = z.input<typeof skillDraftDecisionSchema>;
