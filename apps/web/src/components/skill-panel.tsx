import { builtInSkills, hidesText } from "@af/core/api-contract";
import { PencilIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Markdown } from "@/components/markdown";
import { SkillDialog } from "@/components/skill-settings";
import { Button } from "@/components/ui/button";
import { useSkill, useSkills } from "@/hooks/use-skills";
import { errorMessage } from "@/lib/format";

/** A skill beside the chat that used it, as it is saved now. */
export function SkillPanel({
  name,
  onRenamed,
}: {
  name: string;
  onRenamed: (name: string) => void;
}) {
  const builtIn = builtInSkills.find((skill) => skill.name === name);
  const list = useSkills(!builtIn);
  const saved = list.data?.find((skill) => skill.name === name);
  const skill = useSkill(saved?.id);
  const [editing, setEditing] = useState(false);
  const edit = useRef<HTMLButtonElement>(null);
  const error = list.error ?? skill.error;
  let content: ReactNode;
  if (builtIn) content = <p>{builtIn.about}</p>;
  else if (skill.data)
    content = (
      <>
        <p className="border-b pb-4 text-muted-foreground">{skill.data.description}</p>
        {hidesText(skill.data.instructions) ? (
          <p className="whitespace-pre-wrap">{skill.data.instructions}</p>
        ) : (
          <Markdown text={skill.data.instructions} />
        )}
      </>
    );
  else if (list.data && !saved)
    content = <p className="text-muted-foreground">You no longer have a skill with this name.</p>;
  else if (error)
    content = (
      <div className="grid justify-items-start gap-2">
        <p role="alert" className="text-destructive">
          {errorMessage(error)}
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => void (list.error ? list : skill).refetch()}
        >
          Try again
        </Button>
      </div>
    );
  else content = <p role="status">Loading skill…</p>;
  return (
    <article aria-label={"Skill: " + name} className="flex h-full flex-col text-sm">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-input pr-2 pl-3 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">/{name}</span>
        {builtIn ? (
          <span className="ml-auto shrink-0 pr-1">Built in</span>
        ) : (
          skill.data && (
            <Button
              ref={edit}
              type="button"
              variant="ghost"
              size="sm"
              aria-haspopup="dialog"
              className="ml-auto shrink-0"
              onClick={() => setEditing(true)}
            >
              <PencilIcon />
              Edit
            </Button>
          )
        )}
      </div>
      <div className="panel-scroll min-h-0 flex-1 overflow-y-auto px-6 pt-6 pb-[30vh]">
        <div className="mx-auto grid max-w-2xl grid-cols-1 gap-4 text-[0.9375rem]/relaxed wrap-anywhere">
          {content}
        </div>
      </div>
      {editing && saved && (
        <SkillDialog
          id={saved.id}
          opener={edit}
          onSaved={(skill) => {
            if (skill.name !== name) onRenamed(skill.name);
          }}
          onClose={() => setEditing(false)}
        />
      )}
    </article>
  );
}
