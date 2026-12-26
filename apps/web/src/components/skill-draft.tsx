import type { SkillDraft } from "@af/core/api-contract";
import { CheckIcon, MessageSquarePlusIcon, ScrollTextIcon } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Markdown } from "@/components/markdown";
import { PluginPreviewReady } from "@/components/plugin-actions";
import { SkillForm, SkillFormDialog } from "@/components/skill-form";
import { Button } from "@/components/ui/button";
import { useDecideSkillDraft, useSkillDrafts } from "@/hooks/use-skills";
import { errorMessage } from "@/lib/format";

/**
 * A link or footnote definition, which Markdown leaves out of what it shows. People save what they
 * see here, so text with one stays as it was written. HTML is shown as text either way.
 */
const HIDDEN = /^\s*(?:[>*+-]\s*|\d+[.)]\s*)*\[[^\]]+\]:/m;

export const SkillInstructions = ({ text }: { text: string }) =>
  HIDDEN.test(text) ? <p className="whitespace-pre-wrap">{text}</p> : <Markdown text={text} />;

const STATUS = {
  pending: "Only you can see and use it",
  saved: "Saved in your skills",
  dismissed: "Dismissed",
  replaced: "Replaced by a newer draft",
} satisfies Record<SkillDraft["status"], string>;

function Draft({ taskId, draft }: { taskId: string; draft: SkillDraft }) {
  const { id, name, description, instructions, status, revision } = draft;
  const decide = useDecideSkillDraft(taskId);
  const [editing, setEditing] = useState(false);
  const card = useRef<HTMLElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  // It can arrive after the answer has already been measured.
  const onReady = useContext(PluginPreviewReady);
  useLayoutEffect(() => onReady?.(), [onReady]);
  const pending = status === "pending";
  const saving = decide.isPending && decide.variables.decision === "save";
  // The buttons are gone once it is decided, so the card takes the focus they had.
  const done = { onSuccess: () => card.current?.focus() };
  return (
    <section
      ref={card}
      tabIndex={-1}
      aria-label={(revision ? "Changes to skill: " : "New skill: ") + name}
      className="mt-3 grid min-w-0 grid-cols-1 gap-3 border bg-card p-4 text-sm wrap-anywhere outline-none"
    >
      <div className="flex min-w-0 items-start gap-3">
        <ScrollTextIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <div className="grid min-w-0 gap-0.5">
          <h4 className="font-medium">
            /{name}
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {revision ? "New version" : "New skill"}
            </span>
          </h4>
          <p className="text-muted-foreground">{description}</p>
        </div>
      </div>
      {pending && (
        <div
          role="group"
          aria-label="Instructions"
          tabIndex={0}
          className="max-h-80 overflow-y-auto border-y py-3 outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <SkillInstructions text={instructions} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span
          role="status"
          className="mr-auto flex items-center gap-1 text-xs text-muted-foreground"
        >
          {status === "saved" && <CheckIcon className="size-4" />}
          {STATUS[status]}
        </span>
        {pending && (
          <div className="ml-auto flex gap-2">
            <Button
              variant="ghost"
              disabled={decide.isPending}
              onClick={() => decide.mutate({ id, decision: "dismiss" }, done)}
            >
              Dismiss
            </Button>
            <Button
              ref={edit}
              variant="outline"
              aria-haspopup="dialog"
              disabled={decide.isPending}
              onClick={() => {
                decide.reset();
                setEditing(true);
              }}
            >
              Edit
            </Button>
            <Button
              disabled={decide.isPending}
              onClick={() =>
                decide.mutate(
                  { id, decision: "save", skill: { name, description, instructions } },
                  done,
                )
              }
            >
              {saving && !editing ? "Saving…" : revision ? "Save changes" : "Save skill"}
            </Button>
          </div>
        )}
        {status === "saved" && (
          <Button asChild variant="outline" size="sm">
            <Link to={"/?skill=" + name}>
              <MessageSquarePlusIcon />
              Use in a new chat
            </Link>
          </Button>
        )}
      </div>
      {decide.error && pending && !editing && (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(decide.error)}
        </p>
      )}
      {editing && (
        <SkillFormDialog
          title="Edit skill"
          description="Change anything before you save it. Only you can see and use it."
          onClose={() => {
            decide.reset();
            setEditing(false);
          }}
          onClosed={() => (edit.current ?? card.current)?.focus()}
        >
          <SkillForm
            skill={{ name, description, instructions }}
            label={revision ? "Save changes" : "Save skill"}
            save={decide}
            onSubmit={({ name, description, instructions }) =>
              decide.mutate(
                { id, decision: "save", skill: { name, description, instructions } },
                { onSuccess: () => setEditing(false) },
              )
            }
            onClose={() => {
              decide.reset();
              setEditing(false);
            }}
          />
        </SkillFormDialog>
      )}
    </section>
  );
}

/** A skill the agent wrote, under the answer that introduces it. */
export function SkillDraftCard({ taskId, id }: { taskId: string; id: string }) {
  const drafts = useSkillDrafts(taskId);
  if (drafts.isPending) return <p role="status">Loading the skill…</p>;
  if (!drafts.data)
    return (
      <Button variant="outline" onClick={() => void drafts.refetch()}>
        Retry loading the skill
      </Button>
    );
  const draft = drafts.data.find((item) => item.id === id);
  return draft && <Draft taskId={taskId} draft={draft} />;
}
