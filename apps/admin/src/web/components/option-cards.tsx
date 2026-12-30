import { CheckIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Up to three cards beside each other. */
export const cardGrid = (cards: number) =>
  cn(
    "grid grid-cols-[minmax(0,1fr)] gap-3",
    cards > 2 ? "sm:grid-cols-[repeat(3,minmax(0,1fr))]" : "sm:grid-cols-[repeat(2,minmax(0,1fr))]",
  );

/** A choice as a card: a radio button where there can only be one, else a checkbox. */
export function OptionCard({
  type,
  name,
  label,
  fullLabel,
  text,
  checked,
  onChange,
  children,
}: {
  type: "radio" | "checkbox";
  /** The same for all radio buttons of a group. */
  name: string;
  label: ReactNode;
  /** For a screen reader, where the label alone could mean two things. */
  fullLabel?: string;
  text?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** What else can be chosen on the card, below its label. */
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col bg-card ring-1 ring-foreground/10 hover:ring-foreground/30 has-[input:checked]:ring-2 has-[input:checked]:ring-foreground has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-4 has-[input:focus-visible]:outline-ring">
      <label className="flex flex-1 cursor-pointer items-start gap-3 p-4">
        <input
          type={type}
          name={name}
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          aria-label={fullLabel}
          aria-labelledby={fullLabel ? undefined : id}
          aria-describedby={text ? `${id}-text` : undefined}
          className="peer sr-only"
        />
        <span
          aria-hidden="true"
          className={cn(
            "mt-0.5 grid size-4 shrink-0 place-items-center border border-foreground/40 peer-checked:border-foreground",
            type === "radio"
              ? "peer-checked:before:size-2 peer-checked:before:bg-foreground"
              : "text-transparent peer-checked:bg-foreground peer-checked:text-background",
          )}
        >
          {type === "checkbox" && <CheckIcon className="size-3.5" />}
        </span>
        <span className="grid min-w-0 gap-0.5">
          <span id={id} className="font-medium">
            {label}
          </span>
          {text && (
            <span id={`${id}-text`} className="text-muted-foreground">
              {text}
            </span>
          )}
        </span>
      </label>
      {children}
    </div>
  );
}

/** One of a few choices that need a word more than a label. They stand side by side. */
export function OptionCards<T extends string>({
  label,
  options,
  value: chosen,
  onChange,
}: {
  /** For a screen reader. */
  label: string;
  options: { value: T; label: string; text: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div role="radiogroup" aria-label={label} className={cardGrid(options.length)}>
      {options.map(({ value, label, text }) => (
        <OptionCard
          key={value}
          type="radio"
          name={id}
          label={label}
          text={text}
          checked={value === chosen}
          onChange={() => onChange(value)}
        />
      ))}
    </div>
  );
}
