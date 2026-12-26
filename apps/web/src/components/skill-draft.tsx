import type { SkillDraft } from "@af/core/api-contract";
import { LoaderIcon, MessageSquarePlusIcon, ScrollTextIcon } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ChatDraft, DraftOutcome, DraftStatus, NextStep } from "@/components/chat-draft";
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
  pending: "",
  saved: "Saved in your skills",
  dismissed: "Not saved",
  replaced: "Replaced by a newer draft",
} satisfies Record<SkillDraft["status"], string>;

const useIt = (name: string) => (
  <Link to={"/?skill=" + name}>
    <MessageSquarePlusIcon />
    Use in a new chat
  </Link>
);

function Draft({
  taskId,
  draft,
  confirmed,
}: {
  taskId: string;
  draft: SkillDraft;
  /** The chat says below that it was saved. */
  confirmed: boolean;
}) {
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
  const done = { onSuccess: () => card.current?.focus({ preventScroll: true }) };
  return (
    <section
      ref={card}
      tabIndex={-1}
      aria-label={(revision ? "Changes to skill: " : "New skill: ") + name}
      className="mt-4 grid min-w-0 grid-cols-1 gap-3 text-sm wrap-anywhere outline-none"
    >
      <ChatDraft
        icon={<ScrollTextIcon aria-hidden="true" className="size-4 shrink-0" />}
        about={
          <h4>
            {revision ? "New version of" : "New skill"} /{name}
          </h4>
        }
      >
        <p className="text-muted-foreground">{description}</p>
        <div
          role="group"
          aria-label="Instructions"
          tabIndex={0}
          className="max-h-96 overflow-y-auto outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <SkillInstructions text={instructions} />
        </div>
      </ChatDraft>
      {pending ? (
        <NextStep
          onDismiss={() => decide.mutate({ id, decision: "dismiss" }, done)}
          dismissLabel={"Dismiss: /" + name}
          disabled={decide.isPending}
        >
          <Button
            type="button"
            size="sm"
            title="Only you can see and use it"
            disabled={decide.isPending}
            onClick={() =>
              decide.mutate(
                { id, decision: "save", skill: { name, description, instructions } },
                done,
              )
            }
          >
            {saving && !editing && <LoaderIcon className="animate-spin" />}
            {revision ? "Save changes" : "Save skill"}
          </Button>
          <Button
            ref={edit}
            type="button"
            size="sm"
            variant="secondary"
            aria-haspopup="dialog"
            disabled={decide.isPending}
            onClick={() => {
              decide.reset();
              setEditing(true);
            }}
          >
            Edit
          </Button>
        </NextStep>
      ) : (
        <DraftStatus
          done={status === "saved"}
          link={status === "saved" && !confirmed && useIt(name)}
        >
          {STATUS[status]}
        </DraftStatus>
      )}
      {decide.error && pending && !editing && (
        <p role="alert" className="text-destructive">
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

/** What came of saving a skill, under what the person said. */
export function SkillDraftOutcome({ taskId, id }: { taskId: string; id: string }) {
  const draft = useSkillDrafts(taskId).data?.find((item) => item.id === id);
  // It was saved with the message, so nothing is left to wait for.
  return draft && <DraftOutcome link={useIt(draft.name)}>I saved it in your skills.</DraftOutcome>;
}

/** A skill the agent wrote, under the answer that introduces it. */
export function SkillDraftCard({
  taskId,
  id,
  confirmed = false,
}: {
  taskId: string;
  id: string;
  confirmed?: boolean;
}) {
  const drafts = useSkillDrafts(taskId);
  if (drafts.isPending) return <p role="status">Loading the skill…</p>;
  if (!drafts.data)
    return (
      <Button variant="outline" onClick={() => void drafts.refetch()}>
        Retry loading the skill
      </Button>
    );
  const draft = drafts.data.find((item) => item.id === id);
  return draft && <Draft taskId={taskId} draft={draft} confirmed={confirmed} />;
}
