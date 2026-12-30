import { useId } from "react";
import type { Contender, Setup } from "@af/admin-api";
import { cardGrid, OptionCard } from "@/components/option-cards";
import type { Json } from "@/lib/api";
import { contenderKey, shortName } from "@/lib/evaluations";

type Effort = NonNullable<Contender["effort"]>;

const capital = (word: string) => word[0]!.toUpperCase() + word.slice(1);
/** Whose model it is: what its full name has before the short one. */
const providerOf = (model: string) => model.slice(0, -shortName(model).length).replace(/:$/, "");

/** How much a model thinks unless somebody says otherwise: as much as the one that is used now. */
const usualEffort = ({ inUse, efforts }: Json<Setup>): Effort =>
  inUse?.effort ?? efforts[Math.floor((efforts.length - 1) / 2)]!;

const ModelName = ({ model }: { model: string }) => (
  <span className="font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{shortName(model)}</span>
);

/** The models as cards. Whoever is chosen also says how much it thinks. */
export function ModelChoice({
  label,
  mode,
  setup,
  chosen,
  onChange,
}: {
  /** For a screen reader. */
  label: string;
  /** `one`: only one of them, with one effort. A judge has no effort to choose. */
  mode: "one" | "compare" | "judges";
  setup: Json<Setup>;
  chosen: Contender[];
  onChange: (chosen: Contender[]) => void;
}) {
  const id = useId();
  const { models, efforts, inUse } = setup;
  const one = mode === "one";
  const judging = mode === "judges";
  const has = new Set(chosen.map(contenderKey));
  /** In the order of the list, whatever was clicked first. */
  const all = models.flatMap((model) =>
    (judging ? [null] : efforts).map((effort) => ({ model, effort })),
  );
  const change = (changed: Contender[], on: boolean) => {
    const keys = new Set(changed.map(contenderKey));
    onChange(
      all.filter((each) =>
        keys.has(contenderKey(each)) ? on : !one && has.has(contenderKey(each)),
      ),
    );
  };
  return (
    <div role={one ? "radiogroup" : "group"} aria-label={label} className={cardGrid(models.length)}>
      {models.map((model) => {
        const mine = chosen.filter((each) => each.model === model);
        // Somebody who changes the model in between keeps the effort.
        const effort = judging ? null : (one && chosen[0]?.effort) || usualEffort(setup);
        return (
          <OptionCard
            key={model}
            type={one ? "radio" : "checkbox"}
            name={id}
            label={<ModelName model={model} />}
            fullLabel={model}
            text={[providerOf(model), mode === "compare" && inUse?.model === model && "in use"]
              .filter(Boolean)
              .join(", ")}
            checked={mine.length > 0}
            onChange={(on) => (on ? change([{ model, effort }], true) : change(mine, false))}
          >
            {!judging && mine.length > 0 && (
              <div
                role="group"
                aria-label={`Effort of ${model}`}
                className="mx-4 mb-4 grid auto-cols-fr grid-flow-col bg-muted p-[3px]"
              >
                {efforts.map((effort) => {
                  const on = has.has(contenderKey({ model, effort }));
                  return (
                    <button
                      key={effort}
                      type="button"
                      aria-pressed={on}
                      onClick={() => change([{ model, effort }], one || !on)}
                      className="h-6.5 px-1 font-medium text-foreground/60 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground dark:aria-pressed:bg-input/60"
                    >
                      {capital(effort)}
                    </button>
                  );
                })}
              </div>
            )}
          </OptionCard>
        );
      })}
    </div>
  );
}

/** Who grades what the models find, as cards like theirs. */
export function JudgeChoice({
  label,
  setup,
  judge,
  onChange,
}: {
  /** For a screen reader. */
  label: string;
  setup: Json<Setup>;
  judge: string;
  onChange: (judge: string) => void;
}) {
  const id = useId();
  return (
    <div role="radiogroup" aria-label={label} className={cardGrid(setup.models.length)}>
      {setup.models.map((model) => (
        <OptionCard
          key={model}
          type="radio"
          name={id}
          label={<ModelName model={model} />}
          fullLabel={model}
          text={[providerOf(model), model === setup.judge && "the usual judge"]
            .filter(Boolean)
            .join(", ")}
          checked={model === judge}
          onChange={() => onChange(model)}
        />
      ))}
    </div>
  );
}
