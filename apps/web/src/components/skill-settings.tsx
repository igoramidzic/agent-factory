import {
  skillDescriptionSchema,
  skillInstructionsSchema,
  skillLimits,
  skillNameSchema,
  type Skill,
  type SkillSummary,
} from "@af/core/api-contract";
import { LoaderIcon, MessageSquarePlusIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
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
import { useDeleteSkill, useSaveSkill, useSkill, useSkills } from "@/hooks/use-skills";
import { errorMessage } from "@/lib/format";
import { undoToast } from "@/lib/undo-toast";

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

function SkillForm({ skill, onClose }: { skill?: Skill | undefined; onClose: () => void }) {
  const id = useId();
  const save = useSaveSkill();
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
        save.mutate(
          { ...values, ...(skill && { id: skill.id, version: skill.version }) },
          { onSuccess: onClose },
        );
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
            {skill ? "Save changes" : "Create skill"}
          </Button>
        </DialogFooter>
      </div>
    </form>
  );
}

/** Makes a skill, or edits the one with this id. */
function SkillDialog({
  id,
  opener,
  onClose,
}: {
  id?: string | undefined;
  /** Gets the focus back. */
  opener: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const skill = useSkill(id);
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
          opener.current?.focus();
        }}
      >
        <DialogHeader className="border-b p-4 pr-10">
          <DialogTitle>{id ? "Edit skill" : "New skill"}</DialogTitle>
          <DialogDescription>
            {id
              ? "Your chats use the changes from their next message."
              : "Instructions you can call up in any chat. Only you can see them."}
          </DialogDescription>
        </DialogHeader>
        {!id || skill.data ? (
          <SkillForm skill={skill.data} onClose={onClose} />
        ) : skill.error ? (
          <div className="grid justify-items-start gap-2 p-4">
            <p role="alert" className="text-destructive">
              {errorMessage(skill.error)}
            </p>
            <Button type="button" variant="outline" onClick={() => void skill.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <p role="status" className="p-4">
            Loading skill…
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SkillRow({
  skill,
  onEdit,
}: {
  skill: SkillSummary;
  onEdit: (button: HTMLButtonElement) => void;
}) {
  const save = useSaveSkill();
  const remove = useDeleteSkill();
  // The row is gone by the time this is over, so nothing here waits for it to be shown.
  const forget = () =>
    remove.mutateAsync(skill.id).then(
      ({ name, description, instructions }) =>
        undoToast("Skill deleted", {
          undo: () => save.mutateAsync({ name, description, instructions }),
          undoing: "Restoring skill…",
          undone: "Skill restored",
        }),
      (error: unknown) => toast.error(errorMessage(error)),
    );
  return (
    <li className="flex min-w-0 items-start gap-4 py-4">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <p className="font-medium wrap-anywhere">/{skill.name}</p>
        <p className="wrap-anywhere text-muted-foreground">{skill.description}</p>
      </div>
      <div className="flex shrink-0 gap-1 text-muted-foreground">
        <Button asChild variant="ghost" size="icon-sm">
          <Link
            to={"/?skill=" + skill.name}
            title="Use in a new chat"
            aria-label={"Use in a new chat: " + skill.name}
          >
            <MessageSquarePlusIcon />
          </Link>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title="Edit"
          aria-label={"Edit skill: " + skill.name}
          onClick={(event) => onEdit(event.currentTarget)}
        >
          <PencilIcon />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title="Delete"
          aria-label={"Delete skill: " + skill.name}
          disabled={remove.isPending}
          onClick={() => void forget()}
        >
          <Trash2Icon />
        </Button>
      </div>
    </li>
  );
}

/** The instructions someone saved to call up in chat by name. */
export function SkillSettings() {
  const list = useSkills();
  /** An id edits that skill. Null makes a new one. */
  const [open, setOpen] = useState<string | null>();
  const opener = useRef<HTMLButtonElement>(null);
  function edit(id: string | null, button: HTMLButtonElement) {
    opener.current = button;
    setOpen(id);
  }
  if (list.isPending) return <p role="status">Loading skills…</p>;
  if (!list.data)
    return (
      <div className="grid justify-items-start gap-2">
        <p role="alert" className="text-destructive">
          {errorMessage(list.error)}
        </p>
        <Button variant="outline" type="button" onClick={() => void list.refetch()}>
          Try again
        </Button>
      </div>
    );
  const skills = list.data;
  return (
    <div className="grid grid-cols-1 gap-8">
      <p className="-mt-2 text-muted-foreground">
        A skill is a set of instructions for work you ask for often. Type <code>/</code> and its
        name at the start of a message to use it. Only you can see and use your skills.
      </p>
      <section aria-label="Your skills" className="grid grid-cols-1">
        <div className="flex items-center gap-3 border-b pb-3">
          <h2 className="font-medium">Your skills</h2>
          <span className="flex-1 text-muted-foreground tabular-nums">
            {skills.length} of {skillLimits.total}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-haspopup="dialog"
            disabled={skills.length >= skillLimits.total}
            onClick={(event) => edit(null, event.currentTarget)}
          >
            <PlusIcon />
            New skill
          </Button>
        </div>
        {skills.length ? (
          <ul aria-label="Skills" className="divide-y">
            {skills.map((skill) => (
              <SkillRow key={skill.id} skill={skill} onEdit={(button) => edit(skill.id, button)} />
            ))}
          </ul>
        ) : (
          <p className="py-6 text-muted-foreground">
            No skills yet. Start with something you keep explaining to the agent, such as how your
            team writes merge requests.
          </p>
        )}
      </section>
      {open !== undefined && (
        <SkillDialog id={open ?? undefined} opener={opener} onClose={() => setOpen(undefined)} />
      )}
    </div>
  );
}
