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

/**
 * How large a request is. `density`: the tokens there really are for each one that a guess by
 * length finds, once the provider has counted an earlier request.
 */
export function estimateContext(
  options: ModelStepOptions,
  tools: ToolSet,
  messages: ModelMessage[],
  density = 1,
): AgentContext {
  const estimate = (text: string) => Math.ceil((text.length / 4) * density);
  const counts = {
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
    role: "author",
    limit: contextLimit(options.model, options.contextBudget),
    used: counts.instructions + counts.messages + counts.agent + counts.tools,
    estimated: true,
    compacting: false,
    ...counts,
  };
}
