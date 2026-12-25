import {
  skillDescriptionSchema,
  skillInstructionsSchema,
  skillLimits,
  skillNameSchema,
} from "@af/core/api-contract";
import { LoaderIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/format";

/** Turns what someone types into a name as they type it: "Fix tests" becomes "fix-tests". */
const nameAsTyped = (text: string) =>
  text
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-/, "");

const schemas = {
  name: skillNameSchema,
  description: skillDescriptionSchema,
  instructions: skillInstructionsSchema,
};
type Field = keyof typeof schemas;

export type SkillText = Record<Field, string>;

export function SkillForm({
  skill,
  label,
  save,
  onSubmit,
  onClose,
}: {
  /** What the form starts from. */
  skill?: SkillText | undefined;
  /** Says what sending it does. */
  label: string;
  save: { isPending: boolean; error: Error | null };
  onSubmit: (skill: SkillText) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [values, setValues] = useState({
    name: skill?.name ?? "",
    description: skill?.description ?? "",
    instructions: skill?.instructions ?? "",
  });
  // A problem shows once its field was left or the form was sent, not while someone is typing.
  const [checked, setChecked] = useState<Partial<Record<Field, true>>>({});
  const problem = (field: Field) =>
    schemas[field].safeParse(values[field]).error?.issues[0]?.message;

  function field(name: Field, label: string, hint: ReactNode) {
    const error = checked[name] && problem(name);
    return {
      wrap: (control: ReactNode) => (
        <div className="grid min-w-0 gap-1.5">
          <label htmlFor={id + name} className="font-medium">
            {label}
          </label>
          {control}
          {error ? (
            <p id={id + name + "-note"} role="alert" className="text-destructive">
              {error}
            </p>
          ) : (
            <p id={id + name + "-note"} className="text-muted-foreground">
              {hint}
            </p>
          )}
        </div>
      ),
      props: {
        id: id + name,
        value: values[name],
        readOnly: save.isPending,
        maxLength: skillLimits[name],
        "aria-invalid": !!error,
        "aria-describedby": id + name + "-note",
        onBlur: () => {
          if (values[name]) setChecked((before) => ({ ...before, [name]: true }));
        },
      },
    };
  }
  const name = field(
    "name",
    "Name",
    <>
      Type <code>/{values.name || "fix-tests"}</code> at the start of a message to use it.
    </>,
  );
  const description = field(
    "description",
    "Description",
    "What it does and when to use it. The agent also reads this to tell what you ask for.",
  );
  const instructions = field(
    "instructions",
    "Instructions",
    "What the agent should know or do. Leave out what it would do anyway, and keep secrets out.",
  );
  const set = (change: Partial<typeof values>) => setValues((before) => ({ ...before, ...change }));
  return (
    <form
      className="contents"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending) return;
        setChecked({ name: true, description: true, instructions: true });
        const wrong = (Object.keys(schemas) as Field[]).find(problem);
        if (wrong) return document.getElementById(id + wrong)?.focus();
        onSubmit(values);
      }}
    >
      <DialogBody className="m-0 block p-4">
        <div className="grid min-w-0 grid-cols-1 gap-4">
          {name.wrap(
            <Input
              {...name.props}
              autoFocus
              autoCapitalize="none"
              spellCheck={false}
              placeholder="fix-tests"
              onChange={(event) => set({ name: nameAsTyped(event.target.value) })}
            />,
          )}
          {description.wrap(
            <Textarea
              {...description.props}
              rows={2}
              placeholder="Fix failing tests in a package. Use when a test run or pipeline is red."
              onChange={(event) => set({ description: event.target.value })}
            />,
          )}
          {instructions.wrap(
            <Textarea
              {...instructions.props}
              rows={10}
              className="min-h-48 font-mono"
              placeholder={
                "Run the package’s tests first.\nFix the cause in the code. Change a test only when it is wrong, and say why.\nFinish with the command you ran and its result."
              }
              onChange={(event) => set({ instructions: event.target.value })}
            />,
          )}
        </div>
      </DialogBody>
      <div className="grid min-w-0 grid-cols-1 gap-3 border-t p-4">
        {save.error && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {errorMessage(save.error)}
          </p>
        )}
        <DialogFooter className="flex-row justify-end">
          <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending && <LoaderIcon className="animate-spin" />}
            {label}
          </Button>
        </DialogFooter>
      </div>
    </form>
  );
}

/** Holds the form. `onClosed` puts the focus back where it was. */
export function SkillFormDialog({
  title,
  description,
  onClose,
  onClosed,
  children,
}: {
  title: string;
  description: string;
  onClose: () => void;
  onClosed: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="gap-0 p-0 sm:max-w-2xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <DialogHeader className="border-b p-4 pr-10">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}
