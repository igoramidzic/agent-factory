import { skillLimits, type Skill, type SkillSummary } from "@af/core/api-contract";
import { MessageSquarePlusIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { SkillForm, SkillFormDialog } from "@/components/skill-form";
import { Button } from "@/components/ui/button";
import { useDeleteSkill, useSaveSkill, useSkill, useSkills } from "@/hooks/use-skills";
import { useNow } from "@/hooks/use-now";
import { errorMessage, formatAge } from "@/lib/format";
import { undoToast } from "@/lib/undo-toast";

/** Makes a skill, or edits the one with this id. */
export function SkillDialog({
  id,
  opener,
  onSaved,
  onClose,
}: {
  id?: string | undefined;
  /** Gets the focus back. */
  opener: RefObject<HTMLButtonElement | null>;
  onSaved?: (skill: Skill) => void;
  onClose: () => void;
}) {
  const skill = useSkill(id);
  const save = useSaveSkill();
  const { data } = skill;
  return (
    <SkillFormDialog
      title={id ? "Edit skill" : "New skill"}
      description={
        id
          ? "Your chats use the changes from their next message."
          : "Instructions you can call up in any chat. Only you can see them."
      }
      onClose={onClose}
      onClosed={() => opener.current?.focus()}
    >
      {!id || data ? (
        <SkillForm
          skill={data}
          automatic={data?.automatic ?? true}
          label={id ? "Save changes" : "Create skill"}
          save={save}
          onSubmit={(values) =>
            save.mutate(
              { ...values, ...(data && { id: data.id, version: data.version }) },
              {
                onSuccess: (saved) => {
                  onSaved?.(saved);
                  onClose();
                },
              },
            )
          }
          onClose={onClose}
        />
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
    </SkillFormDialog>
  );
}

function SkillRow({
  skill,
  onEdit,
}: {
  skill: SkillSummary;
  onEdit: (button: HTMLButtonElement) => void;
}) {
  const now = useNow(60_000);
  const save = useSaveSkill();
  const remove = useDeleteSkill();
  // The row is gone by the time this is over, so nothing here waits for it to be shown.
  const forget = () =>
    remove.mutateAsync(skill.id).then(
      ({ name, description, instructions, automatic }) =>
        undoToast("Skill deleted", {
          undo: () => save.mutateAsync({ name, description, instructions, automatic }),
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
        <p className="mt-1 text-muted-foreground tabular-nums">
          {[
            !skill.automatic && "Only when you name it",
            skill.lastUsedAt
              ? `Used ${skill.uses === 1 ? "once" : `${skill.uses} times`} · ${formatAge(skill.lastUsedAt, now)}`
              : "Not used yet",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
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
        A skill is a set of instructions for work you ask for often. The agent uses one when it fits
        your request, or when you type <code>/</code> and its name at the start of a message. Only
        you can see and use your skills.
      </p>
      <section aria-label="Your skills" className="grid grid-cols-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b pb-3">
          <h2 className="font-medium">Your skills</h2>
          <span className="flex-1 text-muted-foreground tabular-nums">
            {skills.length} of {skillLimits.total}
          </span>
          <Button asChild size="sm" variant="ghost">
            <Link to="/?skill=create-skill">
              <MessageSquarePlusIcon />
              Write with the agent
            </Link>
          </Button>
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
            team writes merge requests. Write it yourself, or describe it to the agent and let it
            draft the skill.
          </p>
        )}
      </section>
      {open !== undefined && (
        <SkillDialog id={open ?? undefined} opener={opener} onClose={() => setOpen(undefined)} />
      )}
    </div>
  );
}
