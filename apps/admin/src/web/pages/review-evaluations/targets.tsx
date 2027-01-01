import { TargetIcon } from "lucide-react";
import { useId, useState } from "react";
import type { Compared, Targets } from "@af/admin-api";
import { useChange } from "@/components/evaluations/actions";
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

const FIELDS: { name: keyof Targets; label: string; unit: string; text: string; most: number }[] = [
  {
    name: "bugs",
    label: "Bugs found",
    unit: "of 100 fewer",
    text: "How many fewer they may find than the old ones. With 0 they have to find at least as many.",
    most: 100,
  },
  {
    name: "falseAlarms",
    label: "False alarms",
    unit: "in 10 reviews more",
    text: "How many more they may raise than the old ones. With 0 they may raise no more.",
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
    text: "How many more they may use than the old ones. Leave it empty for no target.",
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

/** What new instructions have to reach before they replace the old ones. It is the same for everybody. */
export function TargetsButton({ targets }: { targets: Json<Compared["targets"]> }) {
  const [open, setOpen] = useState(false);
  const written = () =>
    Object.fromEntries(FIELDS.map(({ name }) => [name, String(targets[name] ?? "")])) as Record<
      keyof Targets,
      string
    >;
  const [texts, setTexts] = useState(written);
  const id = useId();
  const save = useChange(
    "/evaluations",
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
              <DialogTitle>What new instructions have to reach</DialogTitle>
              <DialogDescription>
                They count in every comparison of instructions, for everybody. New ones also do not
                pass if they never find a serious bug that the old ones always find.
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
