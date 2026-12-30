import { TargetIcon } from "lucide-react";
import { useId, useState } from "react";
import type { Report, Targets } from "@af/admin-api";
import { Refusal } from "@/components/refusal";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { post, type Json } from "@/lib/api";
import { useChange } from "./actions";

const FIELDS: { name: keyof Targets; label: string; unit: string; text: string; most: number }[] = [
  {
    name: "bugs",
    label: "Bugs found",
    unit: "of 100 fewer",
    text: "How many fewer it may find than the current version. With 0 it has to find at least as many.",
    most: 100,
  },
  {
    name: "falseAlarms",
    label: "False alarms",
    unit: "in 10 reviews more",
    text: "How many more it may raise than the current version. With 0 it may raise no more.",
    most: 100,
  },
  {
    name: "failed",
    label: "Reviews that fail",
    unit: "of 100",
    text: "How many may come to no result.",
    most: 100,
  },
  {
    name: "tokens",
    label: "Tokens for a review",
    unit: "% more",
    text: "How many more it may use than the current version. Leave it empty for no target.",
    most: 1000,
  },
];

/** What a text means. Undefined: no number that can be a target. */
function numberOf(
  text: string,
  { name, most }: (typeof FIELDS)[number],
): number | null | undefined {
  if (!text.trim()) return name === "tokens" ? null : undefined;
  const value = Number(text.trim().replace(",", "."));
  return value >= 0 && value <= most ? value : undefined;
}

/** What a version has to reach before it can be released. It is the same for everybody. */
export function TargetsButton({ targets }: { targets: Json<Report["targets"]> }) {
  const [open, setOpen] = useState(false);
  const written = () =>
    Object.fromEntries(FIELDS.map(({ name }) => [name, String(targets[name] ?? "")])) as Record<
      keyof Targets,
      string
    >;
  const [texts, setTexts] = useState(written);
  const id = useId();
  const save = useChange(
    (targets: Targets | null) => post("/evaluations/targets", { targets }),
    () => setOpen(false),
  );
  const values = FIELDS.map((field) => [field.name, numberOf(texts[field.name], field)] as const);
  const ready = values.every(([, value]) => value !== undefined);
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          save.reset();
          setTexts(written());
          setOpen(true);
        }}
      >
        <TargetIcon />
        Targets
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <form
            className="contents"
            onSubmit={(event) => {
              event.preventDefault();
              if (ready) save.mutate(Object.fromEntries(values) as unknown as Targets);
            }}
          >
            <DialogHeader>
              <DialogTitle>What a new version has to reach</DialogTitle>
              <DialogDescription>
                These count in every report, for everybody. A version that never finds a serious bug
                which the current one always finds is not ready either, whatever stands here.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4">
              {FIELDS.map((field) => (
                <div key={field.name} className="grid gap-1.5">
                  <label htmlFor={`${id}-${field.name}`} className="font-medium">
                    {field.label}
                  </label>
                  <InputGroup className="w-64 bg-card">
                    <InputGroupInput
                      id={`${id}-${field.name}`}
                      inputMode="decimal"
                      autoComplete="off"
                      aria-invalid={numberOf(texts[field.name], field) === undefined}
                      value={texts[field.name]}
                      onChange={(event) => setTexts({ ...texts, [field.name]: event.target.value })}
                    />
                    <InputGroupAddon align="inline-end">{field.unit}</InputGroupAddon>
                  </InputGroup>
                  <p className="text-muted-foreground">{field.text}</p>
                </div>
              ))}
            </div>
            <Refusal error={save.error} />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={targets.usual || save.isPending}
                onClick={() => save.mutate(null)}
              >
                Back to the usual ones
              </Button>
              <Button type="submit" disabled={!ready || save.isPending}>
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
