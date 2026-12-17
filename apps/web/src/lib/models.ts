import type { CatalogResponse } from "@af/core/api-contract";
import { EFFORTS, type Effort } from "@af/core/domain";

export type TaskModels = NonNullable<CatalogResponse["taskModels"]>;
export { EFFORTS, type Effort };

/** The composer's choice. `pinned` means a specific model rather than the recommended set. */
export interface ModelChoice {
  model: string;
  effort: Effort;
  pinned: boolean;
}

export const EFFORT_LABELS: Record<Effort, string> = {
  low: "Light",
  medium: "Medium",
  high: "High",
};

const WORDS: Record<string, string> = { gpt: "GPT", ai: "AI" };

/** `vertex:claude-sonnet-4-5@20250929` reads as `Claude Sonnet 4.5`. */
export function modelName(id: string): string {
  const bare = (id.slice(id.indexOf(":") + 1).split("@")[0] ?? "").split("/").pop() ?? "";
  const words: string[] = [];
  for (const part of bare.split(/[-_\s]+/)) {
    if (!part || /^\d{8}$/.test(part) || part === "latest") continue;
    const previous = words.at(-1);
    // Version numbers come split by dashes: 4-5 is 4.5, but a date is dropped above.
    if (/^\d{1,2}$/.test(part) && previous && /(?:^|-)\d+(?:\.\d+)*$/.test(previous)) {
      words[words.length - 1] = `${previous}.${part}`;
    } else if (/^\d/.test(part) && previous === "GPT") {
      words[words.length - 1] = `GPT-${part}`;
    } else {
      const known = WORDS[part.toLowerCase()];
      words.push(known ?? (/^[a-z]+$/i.test(part) ? part[0]!.toUpperCase() + part.slice(1) : part));
    }
  }
  return words.join(" ") || id;
}

/** Display names for every ID, with the provider added where two would read the same. */
export function modelNames(ids: readonly string[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(modelName(id), (counts.get(modelName(id)) ?? 0) + 1);
  return new Map(
    ids.map((id) => {
      const name = modelName(id);
      const provider = id.includes(":") ? id.slice(0, id.indexOf(":")) : "";
      return [id, (counts.get(name) ?? 0) > 1 && provider ? `${name} (${provider})` : name];
    }),
  );
}

export interface Stop {
  model: string;
  effort: Effort;
}

/** The recommended set: every model, lightest first, each from light to high thinking. */
export function ladder(models: TaskModels): Stop[] {
  return models.available.flatMap((model) => EFFORTS.map((effort) => ({ model, effort })));
}

export function defaultChoice(models: TaskModels): ModelChoice {
  return { model: models.default, effort: models.effort ?? "medium", pinned: false };
}

/** A saved choice that still fits the catalog, or the deployment's default. */
export function currentChoice(
  models: TaskModels,
  saved: { model?: string | undefined; effort?: Effort | undefined; pinned?: boolean | undefined },
): ModelChoice {
  const fallback = defaultChoice(models);
  if (!saved.model || !models.available.includes(saved.model)) return fallback;
  return {
    model: saved.model,
    effort: saved.effort && EFFORTS.includes(saved.effort) ? saved.effort : fallback.effort,
    pinned: saved.pinned ?? false,
  };
}
