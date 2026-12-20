import { chatAttachmentSchema, type ChatAttachment, type ChatIntent } from "@af/core/api-contract";
import { PaperclipIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export function ChatModes({
  value,
  onChange,
  execute,
  edit,
  disabled,
  general = false,
  compact = false,
}: {
  value: ChatIntent;
  onChange: (intent: ChatIntent) => void;
  execute: boolean;
  edit: boolean;
  disabled?: boolean;
  general?: boolean;
  compact?: boolean;
}) {
  const hints = {
    ask: general
      ? "Ask without a repository. Choose one to work on code."
      : "Read code and answer without running commands.",
    plan: "Propose or revise a plan without making changes.",
    edit: edit
      ? "Edit the primary repository or run checks. Publishing is separate."
      : "Run isolated checks without saving edits.",
  };
  return (
    <>
      <div className="inline-flex gap-0.5 bg-muted p-0.5" role="group" aria-label="Chat mode">
        {(["ask", "plan", "edit"] as const).map(
          (mode) =>
            (!general || mode === "ask") &&
            (mode !== "edit" || execute) && (
              <Button
                key={mode}
                type="button"
                size="xs"
                variant={mode === value ? "outline" : "ghost"}
                title={hints[mode]}
                disabled={disabled}
                aria-pressed={value === mode}
                onClick={() => onChange(mode)}
              >
                {mode === "ask" ? "Ask" : mode === "plan" ? "Plan" : edit ? "Edit" : "Run checks"}
              </Button>
            ),
        )}
      </div>
      <span className={compact ? "sr-only" : "text-muted-foreground max-sm:order-last"}>
        {hints[value]}
      </span>
    </>
  );
}

async function screenshot(file: File) {
  if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 5000000) throw Error();
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const ratio = Math.min(1, 1300 / bitmap.width, 1200 / bitmap.height);
    canvas.width = Math.round(bitmap.width * ratio);
    canvas.height = Math.round(bitmap.height * ratio);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const encoded = canvas.toDataURL("image/png").split(",")[1];
    if (!encoded || encoded.length > 180000) throw Error();
    return encoded;
  } finally {
    bitmap.close();
  }
}

function AttachmentPicker({
  general,
  images,
  add,
}: {
  images: boolean;
  general: boolean;
  add: (value: ChatAttachment) => void;
}) {
  const [kind, setKind] = useState(general ? "excerpt" : "source");
  const [path, setPath] = useState("");
  const [first, setFirst] = useState("1");
  const [last, setLast] = useState("");
  const [text, setText] = useState("");
  const [png, setPng] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const attachment = chatAttachmentSchema.safeParse(
    kind === "source"
      ? { kind, path, startLine: Number(first), ...(last && { endLine: Number(last) }) }
      : kind === "excerpt"
        ? { kind, text }
        : { kind, png, reviewed },
  );
  return (
    <>
      <DialogTitle>Attach context</DialogTitle>
      <DialogDescription>
        Only for this turn. Remove private data and secrets before sending to the model.
      </DialogDescription>
      <div className="flex flex-wrap gap-1">
        {(general ? ["excerpt", "screenshot"] : ["source", "excerpt", "screenshot"]).map(
          (option) => (
            <Button
              type="button"
              variant={kind === option ? "secondary" : "ghost"}
              size="xs"
              key={option}
              aria-pressed={kind === option}
              onClick={() => setKind(option)}
            >
              {option === "source"
                ? "Source lines"
                : option === "excerpt"
                  ? "Paste text"
                  : "Screenshot"}
            </Button>
          ),
        )}
      </div>
      {kind === "source" ? (
        <>
          <label>
            Repository path
            <Input
              placeholder="src/auth.ts"
              maxLength={480}
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
          </label>
          <div className="flex gap-2">
            <label>
              First line
              <Input
                type="number"
                min={1}
                value={first}
                onChange={(e) => setFirst(e.target.value)}
              />
            </label>
            <label>
              Last line
              <Input
                type="number"
                min={1}
                placeholder="Auto"
                value={last}
                onChange={(e) => setLast(e.target.value)}
              />
            </label>
          </div>
          <p>
            Source files come from the primary repository. Leave the last line blank for up to 200
            lines.
          </p>
        </>
      ) : kind === "excerpt" ? (
        <label>
          Error or excerpt
          <Textarea
            className="max-h-44"
            rows={5}
            maxLength={8000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {text.length} / 8,000
        </label>
      ) : !images ? (
        <p role="status">
          Screenshots are unavailable for this model. Paste a text excerpt instead.
        </p>
      ) : (
        <>
          <label>
            PNG or JPEG, up to 5 MB
            <Input
              type="file"
              accept="image/png,image/jpeg"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                setPng("");
                setReviewed(false);
                setError(false);
                if (!file) return;
                setBusy(true);
                void screenshot(file)
                  .then(setPng, () => setError(true))
                  .finally(() => setBusy(false));
              }}
            />
          </label>
          {error && (
            <p role="alert">Could not prepare this image. Crop the screenshot and try again.</p>
          )}
          {png && (
            <>
              <img
                alt="Screenshot preview"
                className="max-h-48 w-full object-contain"
                src={"data:image/png;base64," + png}
              />
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={reviewed}
                  onChange={(e) => setReviewed(e.target.checked)}
                />
                I checked the image and removed secrets.
              </label>
            </>
          )}
        </>
      )}
      <Button
        type="button"
        disabled={!attachment.success || (kind === "screenshot" && !images)}
        onClick={() => {
          if (attachment.success) add(attachment.data);
        }}
      >
        Attach to message
      </Button>
    </>
  );
}

export function ChatTurnControls({
  attachment,
  onAttach,
  images,
  ...modes
}: Parameters<typeof ChatModes>[0] & {
  attachment: ChatAttachment | undefined;
  onAttach: (value: ChatAttachment | undefined) => void;
  images: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className={
        modes.compact
          ? "flex min-w-0 flex-wrap items-center gap-1 text-xs"
          : "flex min-w-0 flex-wrap items-center gap-1.5 px-2 pt-2 text-xs"
      }
    >
      {!modes.compact && <ChatModes {...modes} />}
      {attachment ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="min-w-0 max-w-full"
          aria-label="Remove attachment"
          disabled={modes.disabled}
          onClick={() => onAttach(undefined)}
        >
          <span className="truncate">
            {attachment.kind === "source"
              ? attachment.path + " · " + attachment.startLine + "–" + (attachment.endLine ?? "…")
              : attachment.kind === "excerpt"
                ? "Text excerpt"
                : "Screenshot"}
          </span>
          <XIcon />
        </Button>
      ) : (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Attach context"
              title="Attach context"
              disabled={modes.disabled}
            >
              {modes.compact ? <PlusIcon /> : <PaperclipIcon />}
            </Button>
          </DialogTrigger>
          <DialogContent
            className="max-h-[90dvh] grid-cols-1 overflow-auto"
            onKeyDown={(e) => e.stopPropagation()}
          >
            <AttachmentPicker
              general={!!modes.general}
              images={images}
              add={(value) => {
                onAttach(value);
                setOpen(false);
              }}
            />
          </DialogContent>
        </Dialog>
      )}
      {modes.compact && <ChatModes {...modes} />}
    </div>
  );
}
