import { useId } from "react";
import { Model } from "@/components/chat-bits";
import { cardGrid, OptionCard } from "@/components/option-cards";
import { providerOf } from "@/lib/evaluations";

/** One of the models, as cards. */
export function ModelCards({
  label,
  models,
  chosen,
  note,
  onChange,
}: {
  /** For a screen reader. */
  label: string;
  models: string[];
  chosen: string | null;
  /** What else to say of one. */
  note?: (model: string) => string | false | null | undefined;
  onChange: (model: string) => void;
}) {
  const id = useId();
  return (
    <div role="radiogroup" aria-label={label} className={cardGrid(models.length)}>
      {models.map((model) => (
        <OptionCard
          key={model}
          type="radio"
          name={id}
          label={<Model model={model} />}
          text={[providerOf(model), note?.(model)].filter(Boolean).join(", ")}
          checked={model === chosen}
          onChange={() => onChange(model)}
        />
      ))}
    </div>
  );
}
