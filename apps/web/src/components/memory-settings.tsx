import { memoryLimits, type MemoryDto } from "@af/core/api-contract";
import { LoaderIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { ComposerAction } from "@/components/composer-action";
import { LoadError } from "@/components/load-error";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useMemories, useMemoryMutation } from "@/hooks/use-memories";
import { errorMessage, formatDay } from "@/lib/format";
import { undoToast } from "@/lib/undo-toast";

const useChange = () =>
  useMemoryMutation((client, changes: Parameters<typeof client.changeMemories>[0]) =>
    client.changeMemories(changes),
  );

function Enabled({ enabled }: { enabled: boolean }) {
  const change = useMemoryMutation((client, on: boolean) => client.setMemoryEnabled(on));
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-6">
        <div className="grid gap-0.5">
          <label htmlFor="memory-enabled" className="font-medium">
            Use memory in chats
          </label>
          <p id="memory-enabled-hint" className="text-muted-foreground">
            When this is off, chats don’t read your memories or add new ones. The list below is
            kept.
          </p>
        </div>
        <Switch
          id="memory-enabled"
          aria-describedby="memory-enabled-hint"
          checked={change.isPending ? change.variables : enabled}
          disabled={change.isPending}
          onCheckedChange={(on) => change.mutate(on)}
        />
      </div>
      {change.error && (
        <p role="alert" className="text-destructive">
          {errorMessage(change.error)}
        </p>
      )}
    </div>
  );
}

/** Tells the agent in plain words what to change. The exchange lasts as long as the page is open. */
function Ask() {
  const [message, setMessage] = useState("");
  const [turns, setTurns] = useState<{ message: string; reply: string }[]>([]);
  const ask = useMemoryMutation((client, input: Parameters<typeof client.askMemory>[0]) =>
    client.askMemory(input),
  );
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns.length, ask.isPending]);
  const pending = ask.isPending && ask.variables.message;
  const said = [...turns, ...(pending ? [{ message: pending, reply: undefined }] : [])];
  const text = pending ? "" : message.trim();
  const canSend = !ask.isPending && !!text;
  return (
    <section aria-label="Ask the agent" className="grid grid-cols-1 gap-3">
      {said.length > 0 && (
        <div
          ref={log}
          role="log"
          aria-label="Conversation about your memories"
          className="grid max-h-80 grid-cols-1 gap-3 overflow-y-auto overscroll-contain wrap-anywhere"
        >
          {said.map((turn, index) => (
            <div key={index} className="grid grid-cols-1 gap-3">
              <p className="ml-auto w-fit max-w-[90%] border bg-card px-3 py-2 whitespace-pre-wrap">
                {turn.message}
              </p>
              {turn.reply === undefined ? (
                <span role="status" className="shimmer w-fit text-xs">
                  Thinking
                </span>
              ) : (
                <p className="whitespace-pre-wrap">{turn.reply}</p>
              )}
            </div>
          ))}
        </div>
      )}
      {ask.error && (
        <p role="alert" className="text-destructive">
          {errorMessage(ask.error)}
        </p>
      )}
      <form
        className="border border-input bg-card text-card-foreground focus-within:border-ring/60 dark:bg-muted"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSend) return;
          ask.mutate(
            { message: text, turns: turns.slice(-memoryLimits.turns) },
            {
              onSuccess: ({ reply }) => {
                setTurns((before) => [...before, { message: text, reply }]);
                setMessage("");
              },
            },
          );
        }}
      >
        <Textarea
          aria-label="Tell the agent what to remember"
          placeholder="Tell the agent what to remember, change or forget…"
          rows={2}
          maxLength={memoryLimits.question}
          className="max-h-[30dvh] min-h-[4.5rem] resize-none border-0 px-3 py-3 text-sm focus-visible:ring-0 md:text-sm dark:bg-transparent [@media(max-height:480px)]:min-h-10"
          readOnly={ask.isPending}
          value={pending ? "" : message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!event.repeat) event.currentTarget.form?.requestSubmit();
          }}
        />
        <div className="flex justify-end px-2 pb-2">
          <ComposerAction
            text={text}
            busy={ask.isPending}
            disabled={false}
            resume={false}
            canSend={canSend}
          />
        </div>
      </form>
    </section>
  );
}

function MemoryForm({ memory, onClose }: { memory?: MemoryDto; onClose: () => void }) {
  const [text, setText] = useState(memory?.text ?? "");
  const change = useChange();
  const ready = !!text.trim() && !change.isPending;
  return (
    <form
      className="grid min-w-0 flex-1 grid-cols-1 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        if (text.trim() === memory?.text) return onClose();
        change.mutate(
          { remember: [{ text, replaces: memory ? [memory.id] : [] }] },
          { onSuccess: onClose },
        );
      }}
    >
      <Textarea
        autoFocus
        aria-label={memory ? "Edit memory" : "New memory"}
        placeholder="Prefers short answers"
        rows={2}
        maxLength={memoryLimits.characters}
        className="min-h-0 text-sm md:text-sm"
        value={text}
        readOnly={change.isPending}
        onChange={(event) => setText(event.target.value)}
        onFocus={({ currentTarget: { value }, currentTarget }) =>
          currentTarget.setSelectionRange(value.length, value.length)
        }
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") onClose();
          if (event.key !== "Enter" || event.shiftKey) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
      />
      {change.error && (
        <p role="alert" className="text-destructive">
          {errorMessage(change.error)}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!ready}>
          {change.isPending && <LoaderIcon className="animate-spin" />}
          Save
        </Button>
      </div>
    </form>
  );
}

function MemoryRow({ memory }: { memory: MemoryDto }) {
  /** False once it has been edited: the button it was opened with then takes the focus back. */
  const [editing, setEditing] = useState<boolean>();
  const [now] = useState(() => Date.now());
  const change = useChange();
  // The row is gone by the time this is over, so nothing here waits for it to be shown.
  const forget = () =>
    change.mutateAsync({ forget: [memory.id] }).then(
      () =>
        undoToast("Memory deleted", {
          undo: () => change.mutateAsync({ remember: [{ text: memory.text }] }),
          undoing: "Restoring memory…",
          undone: "Memory restored",
        }),
      (error: unknown) => toast.error(errorMessage(error)),
    );
  if (editing)
    return (
      <li className="flex py-4">
        <MemoryForm memory={memory} onClose={() => setEditing(false)} />
      </li>
    );
  return (
    <li className="flex min-w-0 items-start gap-4 py-4">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <p className="wrap-anywhere">{memory.text}</p>
        <p className="text-xs text-muted-foreground">
          {formatDay(memory.updatedAt, now)}
          {memory.taskId && (
            <>
              {" · "}
              <Link
                to={`/c/${memory.taskId}`}
                className="underline-offset-4 hover:text-foreground hover:underline"
              >
                From a chat
              </Link>
            </>
          )}
        </p>
      </div>
      <div className="flex shrink-0 gap-1 text-muted-foreground">
        <Button
          autoFocus={editing === false}
          type="button"
          variant="ghost"
          size="icon-sm"
          title="Edit"
          aria-label={"Edit memory: " + memory.text}
          onClick={() => setEditing(true)}
        >
          <PencilIcon />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title="Delete"
          aria-label={"Delete memory: " + memory.text}
          disabled={change.isPending}
          onClick={() => void forget()}
        >
          <Trash2Icon />
        </Button>
      </div>
    </li>
  );
}

function DeleteAll({ total }: { total: number }) {
  const [open, setOpen] = useState(false);
  const clear = useMemoryMutation((client, _: void) => client.clearMemories());
  return (
    <>
      <Button
        type="button"
        variant="destructive"
        size="sm"
        className="w-fit"
        aria-haspopup="dialog"
        onClick={() => {
          clear.reset();
          setOpen(true);
        }}
      >
        Delete all memories
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!clear.isPending) setOpen(next);
        }}
      >
        <DialogContent className="sm:max-w-md" showCloseButton={!clear.isPending}>
          <DialogHeader className="pr-6">
            <DialogTitle>Delete all memories?</DialogTitle>
            <DialogDescription>
              {total === 1 ? "Your one memory" : `All ${total} memories`} will be deleted for good.
              Your chats stay as they are.
            </DialogDescription>
          </DialogHeader>
          {clear.error && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(clear.error)}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={clear.isPending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={clear.isPending}
              onClick={() => clear.mutate(undefined, { onSuccess: () => setOpen(false) })}
            >
              {clear.isPending && <LoaderIcon className="animate-spin" />}
              Delete all
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** What chats remember about the person: on or off, told in plain words, or edited by hand. */
export function MemorySettings() {
  const list = useMemories();
  const [adding, setAdding] = useState(false);
  if (list.isPending) return <p role="status">Loading memories…</p>;
  if (!list.data) return <LoadError error={list.error} retry={list.refetch} />;
  const { enabled, memories } = list.data;
  return (
    <div className="grid grid-cols-1 gap-8">
      <p className="-mt-2 text-muted-foreground">
        The agent remembers what you tell it about yourself and how you like to work, and uses it in
        all your chats. Only you can see your memories.
      </p>
      <Enabled enabled={enabled} />
      <Ask />
      <section aria-label="Saved memories" className="grid grid-cols-1">
        <div className="flex items-center gap-3 border-b pb-3">
          <h2 className="font-medium">Saved memories</h2>
          <span className="flex-1 text-muted-foreground tabular-nums">
            {memories.length} of {memoryLimits.total}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={adding || memories.length >= memoryLimits.total}
            onClick={() => setAdding(true)}
          >
            <PlusIcon />
            Add
          </Button>
        </div>
        {adding && (
          <div className="flex border-b py-4">
            <MemoryForm onClose={() => setAdding(false)} />
          </div>
        )}
        {memories.length ? (
          // Newest first: what was just saved shows up where people are looking.
          <ul aria-label="Memories" className="divide-y">
            {memories.toReversed().map((memory) => (
              <MemoryRow key={memory.id} memory={memory} />
            ))}
          </ul>
        ) : (
          !adding && (
            <p className="py-6 text-muted-foreground">
              Nothing saved yet. Tell the agent something about yourself above, or in any chat.
            </p>
          )
        )}
      </section>
      {memories.length > 0 && <DeleteAll total={memories.length} />}
    </div>
  );
}
