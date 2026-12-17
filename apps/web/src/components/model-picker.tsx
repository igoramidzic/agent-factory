import { CheckIcon, ChevronRightIcon, RotateCcwIcon, ZapIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import {
  defaultChoice,
  EFFORT_LABELS,
  EFFORTS,
  ladder,
  modelNames,
  type ModelChoice,
  type TaskModels,
} from "@/lib/models";

const trigger =
  "h-7 min-w-0 max-w-full gap-1 border-transparent bg-transparent px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground";

/**
 * One model is shown as text. Two are a plain choice. Three or more get a
 * slider through the recommended set, or through the thinking levels of one
 * chosen model.
 */
export function ModelPicker({
  models,
  value,
  onChange,
  disabled,
}: {
  models: TaskModels;
  value: ModelChoice;
  onChange: (choice: ModelChoice) => void;
  disabled?: boolean;
}) {
  const names = modelNames(models.available);
  const name = (id: string) => names.get(id) ?? id;

  if (models.available.length < 2) {
    return (
      <span
        aria-label="Task model"
        title={value.model}
        className="min-w-0 truncate px-1.5 text-xs text-muted-foreground"
      >
        {name(value.model)}
      </span>
    );
  }

  if (models.available.length === 2) {
    return (
      <Select
        value={value.model}
        onValueChange={(model) => onChange({ ...value, model, pinned: true })}
        disabled={disabled}
      >
        <SelectTrigger size="sm" aria-label="Task model" title={value.model} className={trigger}>
          <span className="truncate">{name(value.model)}</span>
        </SelectTrigger>
        <SelectContent position="popper" align="end" collisionPadding={10}>
          {models.available.map((id) => (
            <SelectItem key={id} value={id} title={id}>
              <span className="wrap-anywhere">{name(id)}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  return <ModelSlider models={models} value={value} onChange={onChange} disabled={disabled} />;
}

function ModelSlider({
  models,
  value,
  onChange,
  disabled,
}: {
  models: TaskModels;
  value: ModelChoice;
  onChange: (choice: ModelChoice) => void;
  disabled?: boolean | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const names = modelNames(models.available);
  const name = (id: string) => names.get(id) ?? id;
  const stops = ladder(models);
  const fallback = defaultChoice(models);
  const effort = EFFORT_LABELS[value.effort];
  const position = value.pinned
    ? EFFORTS.indexOf(value.effort)
    : Math.max(
        0,
        stops.findIndex((stop) => stop.model === value.model && stop.effort === value.effort),
      );
  const atDefault =
    !value.pinned && value.model === fallback.model && value.effort === fallback.effort;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setListing(false);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Task model"
          title={value.model}
          disabled={disabled}
          className={trigger}
        >
          <span className="truncate text-foreground">{name(value.model)}</span>
          <span className="shrink-0">{effort}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        collisionPadding={10}
        ref={content}
        onOpenAutoFocus={(event) => {
          // Start on the slider, so the arrow keys move it straight away.
          const slider = content.current?.querySelector<HTMLElement>("[role=slider]");
          if (slider) {
            event.preventDefault();
            slider.focus();
          }
        }}
        className="w-80 max-w-[calc(100vw-1.25rem)] gap-2 rounded-[16px] p-3 shadow-lg"
      >
        {listing ? (
          <div role="listbox" aria-label="Select model" className="flex flex-col">
            <p className="px-2 py-1.5 text-sm text-muted-foreground">Select model</p>
            <ListOption
              selected={!value.pinned}
              onSelect={() => {
                onChange(fallback);
                setListing(false);
              }}
              label="Default"
              hint="Recommended set of models"
            />
            {models.available.map((id) => (
              <ListOption
                key={id}
                title={id}
                selected={value.pinned && value.model === id}
                onSelect={() => {
                  onChange({ ...value, model: id, pinned: true });
                  setListing(false);
                }}
                label={name(id)}
              />
            ))}
          </div>
        ) : (
          <>
            <div className="relative flex min-h-12 items-center">
              <ZapIcon aria-hidden className="absolute left-1 size-4 text-muted-foreground" />
              <button
                type="button"
                aria-label="Choose a model"
                onClick={() => setListing(true)}
                className="mx-8 flex min-w-0 flex-1 flex-col items-center rounded-[10px] px-2 py-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-info/40"
              >
                {value.pinned ? (
                  <span className="flex max-w-full items-center gap-1 text-base">
                    <span className="truncate font-medium">{name(value.model)}</span>
                    <span className="shrink-0 text-muted-foreground">{effort}</span>
                    <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                  </span>
                ) : (
                  <>
                    <span className="text-base font-semibold text-info">{effort}</span>
                    <span className="flex max-w-full items-center gap-0.5 text-sm text-muted-foreground">
                      <span className="truncate">{name(value.model)}</span>
                      <ChevronRightIcon className="size-4 shrink-0" />
                    </span>
                  </>
                )}
              </button>
              {!value.pinned && !atDefault && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Reset to default"
                  title="Reset to default"
                  className="absolute right-0 rounded-full text-muted-foreground"
                  onClick={() => {
                    onChange(fallback);
                    // The button goes away at the default, so keep focus in the popover.
                    content.current?.querySelector<HTMLElement>("[role=slider]")?.focus();
                  }}
                >
                  <RotateCcwIcon />
                </Button>
              )}
            </div>
            <div className="px-1 pb-1">
              <Slider
                label={value.pinned ? "Thinking" : "Model and thinking"}
                min={0}
                max={value.pinned ? EFFORTS.length - 1 : stops.length - 1}
                step={1}
                value={[position]}
                valueText={`${name(value.model)}, ${effort}`}
                onValueChange={([index = 0]) => {
                  if (value.pinned) {
                    onChange({ ...value, effort: EFFORTS[index] ?? value.effort });
                  } else {
                    const stop = stops[index];
                    if (stop) onChange({ ...stop, pinned: false });
                  }
                }}
              />
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function ListOption({
  label,
  hint,
  title,
  selected,
  onSelect,
}: {
  label: string;
  hint?: string;
  title?: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      title={title}
      onClick={onSelect}
      className="flex items-center gap-2 rounded-[10px] px-2 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="wrap-anywhere">{label}</span>
        {hint && <span className="text-muted-foreground">{hint}</span>}
      </span>
      {selected && <CheckIcon className="size-3.5 shrink-0" />}
    </button>
  );
}
