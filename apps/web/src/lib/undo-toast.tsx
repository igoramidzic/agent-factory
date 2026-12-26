import { toast } from "sonner";
import { Kbd } from "@/components/ui/kbd";
import { errorMessage } from "@/lib/format";

/** How long a toast's content takes to fade out before new content fades in. */
const FADE_MS = 150;
/** Undoing is usually quicker than this, and then it goes straight to the result. */
const PATIENCE_MS = 400;
/** Once shown, the progress message stays long enough to read. */
const READABLE_MS = 600;
const SHOWN_MS = 4000;

/** Hides what is in the toast but not the toast. Sonner's own fade is slower, hence the `!`. */
const FADED = "*:opacity-0 *:pointer-events-none *:duration-150!";
const FADING_IN = "*:duration-150!";

/** Sonner puts its close button on the toast's corner. Here it is the last thing in the row. */
const CLOSE =
  "static! order-last size-6! shrink-0 transform-none! border-0! bg-transparent! text-muted-foreground! hover:text-foreground! [&_svg]:size-3.5";
const UNDO = "gap-1! rounded-none! bg-muted! text-foreground! hover:bg-accent!";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Deed = {
  /** What was done, such as "Archived". Doing the same again counts up in the toast on screen. */
  did: string;
  /** What it was done to: one, and several. */
  noun: [one: string, many: string];
  undo: () => Promise<unknown>;
};
type Batch = { id: string | number; key: string; undos: Deed["undo"][]; run: () => void };

/** The toasts that can still be undone, the latest last. */
let batches: Batch[] = [];
/** Whether something was typed since the latest of them, which ⌘Z then takes back first. */
let typed = false;

function close(batch: Batch) {
  batches = batches.filter((other) => other !== batch);
  if (batches.length) return;
  document.removeEventListener("input", onInput, true);
  window.removeEventListener("keydown", onKey);
}

/** Leaves out toasts that were dismissed in code and have yet to say so. */
function openBatches() {
  const shown = new Set(toast.getToasts().map(({ id }) => id));
  return batches.filter(({ id }) => shown.has(id));
}

function onInput() {
  typed = true;
}

/** ⌘Z or Ctrl+Z undoes the latest thing done, which may have been typing. */
function onKey(event: KeyboardEvent) {
  if (
    event.key.toLowerCase() !== "z" ||
    !(event.metaKey || event.ctrlKey) ||
    event.shiftKey ||
    event.altKey ||
    event.repeat ||
    event.isComposing ||
    // The chat box keeps a history of its own.
    event.defaultPrevented ||
    (typed &&
      event.target instanceof Element &&
      event.target.closest("input,textarea,[contenteditable]:not([contenteditable=false])"))
  )
    return;
  const batch = openBatches().at(-1);
  if (!batch) return;
  event.preventDefault();
  batch.run();
}

/** Takes everything back, the latest first. One that fails does not keep the others from it. */
async function undoAll(undos: Deed["undo"][]) {
  const errors: unknown[] = [];
  for (const undo of undos.toReversed()) {
    try {
      await undo();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw errors[0];
}

/**
 * Says something was done, with an Undo button that ⌘Z presses too. Doing the same again while
 * it is on screen updates that toast, and Undo then takes back all of it. Undoing also happens
 * in the same toast, fading from one message to the next.
 */
export function undoToast({ did, noun, undo }: Deed) {
  const key = `${did} ${noun[0]}`;
  const things = (count: number) => (count === 1 ? noun[0] : `${count} ${noun[1]}`);
  const batch: Batch = openBatches().find((open) => open.key === key) ?? {
    id: "",
    key,
    undos: [],
    run: () => {
      // The button can still be pressed from the keyboard while it fades.
      if (!batches.includes(batch)) return;
      close(batch);
      void run();
    },
  };
  batch.undos.push(undo);
  const count = batch.undos.length;
  const message = () => `${did} ${things(batch.undos.length)}`;

  const run = async () => {
    const { id, undos } = batch;
    const undoing = `Restoring ${things(undos.length)}…`;
    // Sonner only restarts the closing timer when the duration changes, so it is held open
    // until the result, which clears the duration and gets its full time on screen.
    const held = { id, duration: Infinity };
    const result = { id, action: undefined, className: FADING_IN, duration: undefined };
    let settled = false;
    const outcome = undoAll(undos)
      .then(
        () => () => toast.success(`Restored ${things(undos.length)}`, result),
        (error: unknown) => () => toast.error(errorMessage(error), result),
      )
      .finally(() => (settled = true));

    toast.success(message(), { ...held, className: FADED });
    await Promise.all([wait(FADE_MS), Promise.race([outcome, wait(PATIENCE_MS)])]);
    if (!settled) {
      toast.loading(undoing, { ...held, action: undefined, className: FADING_IN });
      await Promise.all([outcome, wait(READABLE_MS)]);
      toast.loading(undoing, { ...held, className: FADED });
      await wait(FADE_MS);
    }
    (await outcome)();
  };

  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  batch.id = toast.success(message(), {
    ...(count > 1 && { id: batch.id }),
    // A different duration each time, or a toast that was hovered keeps only the time it had left.
    duration: SHOWN_MS + (count % 2),
    closeButton: true,
    classNames: { closeButton: CLOSE, actionButton: UNDO },
    onDismiss: () => close(batch),
    onAutoClose: () => close(batch),
    action: {
      label: (
        <>
          Undo
          <span aria-hidden="true" className="ml-1 flex gap-0.5 max-sm:hidden">
            {[mac ? "⌘" : "Ctrl", "Z"].map((name) => (
              <Kbd key={name} className="h-4.5 min-w-4.5 border bg-popover text-[0.6875rem]">
                {name}
              </Kbd>
            ))}
          </span>
        </>
      ),
      onClick: (event) => {
        // Sonner closes a toast when its button is pressed, unless the press is prevented.
        event.preventDefault();
        batch.run();
      },
    },
  });
  // The latest thing done is the first to be undone.
  batches = [...batches.filter((other) => other !== batch), batch];
  typed = false;
  document.addEventListener("input", onInput, true);
  window.addEventListener("keydown", onKey);
}
