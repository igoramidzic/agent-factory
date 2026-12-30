/**
 * All that a model is told and given for a task. Its version changes with any of it, so that results
 * from before and after a change can be told apart. The text is kept with it, to show what changed.
 */

import { createHash } from "node:crypto";
import type { AgentTool } from "@af/core";
import { investigation } from "@af/core/agent-kit";

/** `prompt`: what the model is told. `tool`: one that it can call. `limit`: how much it gets. */
export type InstructionKind = "prompt" | "tool" | "limit";
export interface Instruction {
  kind: InstructionKind;
  name: string;
  text: string;
}
export interface Instructions {
  version: string;
  parts: Instruction[];
}

export function instructionsOf({
  prompts,
  submits,
  limits,
}: {
  prompts: Record<string, string>;
  /** The tools with which it hands in its results. Those that only read are the same for all. */
  submits: Pick<AgentTool, "name" | "description" | "schema">[];
  limits: Record<string, string | number>;
}): Instructions {
  const { tools, lastStep, steps } = investigation(submits);
  const parts: Instruction[] = [
    ...Object.entries({ ...prompts, "Its last step": lastStep }).map(([name, text]) => ({
      kind: "prompt" as const,
      name,
      text,
    })),
    ...tools.map(({ name, description, input }) => ({
      kind: "tool" as const,
      name,
      text: `${description}\n\n${JSON.stringify(input, null, 2)}`,
    })),
    {
      kind: "limit",
      name: "Limits",
      text: Object.entries({ "Steps of each run": steps, ...limits })
        .map(([name, value]) => `${name}: ${value}`)
        .join("\n"),
    },
  ];
  const version = createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12);
  return { version, parts };
}
