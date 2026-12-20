import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import type { LanguageModel, ModelMessage, ToolSet } from "ai";
import type { AgentContext } from "../../api-contract";
import { DEFAULT_CONTEXT_BUDGET } from "../../domain";
import type { ModelStepOptions } from "../loop";

// Static metadata only. Never instantiate Pi providers or resolve credentials.
// Some factory aliases and older Vertex releases have left the bundled catalog.
const windows = new Map([
  ...[
    ...getBuiltinModels("google"),
    ...getBuiltinModels("google-vertex"),
    ...getBuiltinModels("anthropic"),
  ].map((model) => [model.id, model.contextWindow] as const),
  ["gemini-3-pro", 1_048_576],
  ["gemini-3-pro-preview", 1_048_576],
  ["claude-sonnet-4-5", 200_000],
]);

export function acceptsImages(name: string) {
  const [provider, id, extra] = name.split(":");
  if (!id || extra !== undefined) return false;
  const registry =
    provider === "anthropic" || (provider === "vertex" && id.startsWith("claude-"))
      ? "anthropic"
      : provider === "google"
        ? "google"
        : provider === "vertex"
          ? "google-vertex"
          : null;
  return (
    !!registry && getBuiltinModels(registry).some((m) => m.id === id && m.input.includes("image"))
  );
}

export function contextLimit(model: LanguageModel, budget = DEFAULT_CONTEXT_BUDGET) {
  const id = (typeof model === "string" ? model : model.modelId).split(/[/:]/).pop()!;
  const window = windows.get(id) ?? windows.get(id.replace(/[@-]\d{8}$/, ""));
  return Math.min(budget, window ?? 100_000);
}

type Counts = Pick<AgentContext, "instructions" | "messages" | "agent" | "tools">;
const estimate = (text: string) => Math.ceil(text.length / 4);

/** Estimate only new content between provider measurements. Rebuild after a cut. */
export function estimateContext(
  options: ModelStepOptions,
  tools: ToolSet,
  messages: ModelMessage[],
  previous?: AgentContext,
): AgentContext {
  const counts: Counts = previous
    ? {
        instructions: previous.instructions,
        messages: previous.messages,
        agent: previous.agent,
        tools: previous.tools,
      }
    : {
        instructions: estimate(options.system + JSON.stringify(tools)),
        messages: 0,
        agent: 0,
        tools: 0,
      };
  for (const message of messages) {
    const group =
      message.role === "system"
        ? "instructions"
        : message.role === "assistant"
          ? "agent"
          : message.role === "tool"
            ? "tools"
            : "messages";
    counts[group] += estimate(
      typeof message.content === "string" ? message.content : JSON.stringify(message.content),
    );
  }
  return {
    role: options.role,
    limit: contextLimit(options.model, options.contextBudget),
    used: counts.instructions + counts.messages + counts.agent + counts.tools,
    estimated: true,
    compacting: false,
    ...counts,
  };
}

/** Providers count the full input (including cache hits) but don't itemize
 * messages. Apportion it by estimated size and attribute the reply to the agent. */
export function measuredContext(before: AgentContext, input: number, output: number): AgentContext {
  const scale = input / Math.max(1, before.used);
  const instructions = Math.floor(before.instructions * scale);
  const messages = Math.floor(before.messages * scale);
  const tools = Math.floor(before.tools * scale);
  return {
    ...before,
    used: input + output,
    estimated: false,
    instructions,
    messages,
    tools,
    agent: input - instructions - messages - tools + output,
  };
}
