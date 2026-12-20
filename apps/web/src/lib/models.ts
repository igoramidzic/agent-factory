import type { CatalogResponse, MessageTurn } from "@af/core/api-contract";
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

/** The most steps the recommended set offers. */
export const MAX_STOPS = 6;

/** Every model, lightest first, each from light to high thinking. */
function allStops(models: TaskModels): Stop[] {
  return models.available.flatMap((model) => EFFORTS.map((effort) => ({ model, effort })));
}

const same = (a: Stop, b: Stop) => a.model === b.model && a.effort === b.effort;

/**
 * The recommended set: at most `MAX_STOPS` of all model and thinking pairs,
 * from the lightest to the strongest, evenly spaced and always including the
 * deployment's default.
 */
export function ladder(models: TaskModels): Stop[] {
  const all = allStops(models);
  if (all.length <= MAX_STOPS) return all;
  const last = all.length - 1;
  const picks = Array.from({ length: MAX_STOPS }, (_, i) =>
    Math.round((i * last) / (MAX_STOPS - 1)),
  );
  const start = defaultChoice(models);
  const home = all.findIndex((stop) => same(stop, start));
  if (home >= 0 && !picks.includes(home)) {
    // Swap the default for the nearest inner pick, keeping both ends.
    let nearest = 1;
    for (let i = 2; i < picks.length - 1; i++) {
      if (Math.abs(picks[i]! - home) < Math.abs(picks[nearest]! - home)) nearest = i;
    }
    picks[nearest] = home;
    picks.sort((a, b) => a - b);
  }
  return picks.map((index) => all[index]!);
}

export function defaultChoice(models: TaskModels): ModelChoice {
  return { model: models.default, effort: models.effort ?? "medium", pinned: false };
}

type Selection = Pick<MessageTurn, "model" | "effort">;

/** Queued messages share a turn. A draft can still override its last explicit settings. */
export function chatChoice(
  models: TaskModels,
  task: Selection,
  queued: readonly Selection[],
  draft: Selection & { pinned?: boolean },
) {
  const model = task.model ?? models.default;
  const effort = task.effort ?? models.effort ?? "medium";
  const queuedModel = queued.findLast((m) => m.model)?.model ?? model;
  const queuedEffort = queued.findLast((m) => m.effort)?.effort ?? effort;
  const selected = { model: draft.model ?? queuedModel, effort: draft.effort ?? queuedEffort };
  // Keep exact saved settings when a pair falls between recommended stops.
  const choice = {
    ...selected,
    pinned: !!draft.pinned || !ladder(models).some((stop) => same(stop, selected)),
  };
  const changeModel = choice.model !== model || choice.model !== queuedModel;
  const changeEffort = choice.effort !== effort || choice.effort !== queuedEffort;
  // An existing chat can keep a retired model, including when only effort changes.
  const unavailable = changeModel && !models.available.includes(choice.model);
  const changes =
    changeModel || changeEffort
      ? { ...(changeModel && { model: choice.model }), effort: choice.effort }
      : undefined;
  return { choice, changes, unavailable };
}

/**
 * A saved choice that still fits the catalog, or the deployment's default. A
 * recommended-set choice no longer on the slider moves to its nearest step.
 */
export function currentChoice(
  models: TaskModels,
  saved: { model?: string | undefined; effort?: Effort | undefined; pinned?: boolean | undefined },
): ModelChoice {
  const fallback = defaultChoice(models);
  if (!saved.model || !models.available.includes(saved.model)) return fallback;
  const choice = {
    model: saved.model,
    effort: saved.effort && EFFORTS.includes(saved.effort) ? saved.effort : fallback.effort,
    pinned: saved.pinned ?? false,
  };
  if (choice.pinned) return choice;
  const all = allStops(models);
  const rank = (stop: Stop) => all.findIndex((other) => same(other, stop));
  const target = rank(choice);
  const nearest = ladder(models).reduce((best, stop) =>
    Math.abs(rank(stop) - target) < Math.abs(rank(best) - target) ? stop : best,
  );
  return { ...nearest, pinned: false };
}
