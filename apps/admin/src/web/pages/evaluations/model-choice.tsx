import { useId } from "react";
import type { Contender, Setup } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { Model } from "@/components/chat-bits";
import { cardGrid, OptionCard } from "@/components/option-cards";
import type { Json } from "@/lib/api";
import { shortName } from "@/lib/evaluations";

type Effort = NonNullable<Contender["effort"]>;

const capital = (word: string) => word[0]!.toUpperCase() + word.slice(1);
/** Whose model it is: what its full name has before the short one. */
const providerOf = (model: string) => model.slice(0, -shortName(model).length).replace(/:$/, "");

/** How much a model thinks unless somebody says otherwise: as much as the one that is used now. */
const usualEffort = ({ inUse, efforts }: Json<Setup>): Effort =>
  inUse?.effort ?? efforts[Math.floor((efforts.length - 1) / 2)]!;

/** The models as cards. Whoever is chosen also says how much it thinks. */
export function ModelChoice({
  label,
  judging,
  setup,
  chosen,
  onChange,
}: {
  /** For a screen reader. */
  label: string;
  /** It is tried as a judge, which has no effort to choose. */
  judging: boolean;
  setup: Json<Setup>;
  chosen: Contender | null;
  onChange: (chosen: Contender) => void;
}) {
  const id = useId();
  const { models, efforts, inUse } = setup;
  // Somebody who changes the model in between keeps the effort.
  const effort = judging ? null : (chosen?.effort ?? usualEffort(setup));
  return (
    <div role="radiogroup" aria-label={label} className={cardGrid(models.length)}>
      {models.map((model) => (
        <OptionCard
          key={model}
          type="radio"
          name={id}
          label={<Model model={model} />}
          text={[providerOf(model), !judging && inUse?.model === model && "in use"]
            .filter(Boolean)
            .join(", ")}
          checked={chosen?.model === model}
          onChange={() => onChange({ model, effort })}
        >
          {!judging && chosen?.model === model && (
            <div
              role="group"
              aria-label={`Effort of ${modelName(model)}`}
              className="mx-4 mb-4 grid auto-cols-fr grid-flow-col bg-muted p-[3px]"
            >
              {efforts.map((effort) => (
                <button
                  key={effort}
                  type="button"
                  aria-pressed={effort === chosen.effort}
                  onClick={() => onChange({ model, effort })}
                  className="h-6.5 px-1 font-medium text-foreground/60 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground dark:aria-pressed:bg-input/60"
                >
                  {capital(effort)}
                </button>
              ))}
            </div>
          )}
        </OptionCard>
      ))}
    </div>
  );
}

/** Who grades what the model finds, as cards like theirs. */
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
          label={<Model model={model} />}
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
