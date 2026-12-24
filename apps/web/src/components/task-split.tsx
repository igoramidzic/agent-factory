import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useSideBySide, type PanelState } from "@/hooks/use-changes";
import { cn } from "@/lib/utils";

/** How long the panel takes to open or close (`duration-300`). */
export const SLIDE_MS = 300;
// A little under half of what the sidebar leaves: the page keeps the larger share.
const WIDTH = "clamp(26rem, 45cqw, 64rem)";
/** For anything that slides as the panel or the details open: not while the page arrives. */
export const STILL = "group-data-still/split:transition-none";
/** Neither side is dragged narrower than this, in pixels. */
const NARROWEST = 352;
const KEY_STEP = 32;
const WIDTH_KEY = "agent-factory.panel-width";

function rememberedWidth(): number | null {
  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(saved) && saved >= NARROWEST ? saved : null;
  } catch {
    return null;
  }
}

/**
 * A page with a panel to its right, such as a chat and its changes. Each scrolls by itself, so the
 * panel stays put while the conversation moves. Opening the panel takes its width from
 * the page, and filling the window grows it from there. The edge between them drags to share the room differently, and the choice is kept.
 * `full` gives the panel all of it. Where there is no room for both, the panel covers the page.
 */
export function TaskSplit({
  still = false,
  state,
  panel,
  width = WIDTH,
  children,
}: {
  /**
   * The page is still arriving: whatever opens or makes room now is simply there. Everything in
   * it that slides (`STILL`) waits for this to end, so it moves only for someone on the page.
   */
  still?: boolean;
  state: PanelState;
  panel: ReactNode;
  /** How wide the panel is beside the page until it is dragged. Just under half unless given. */
  width?: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const docked = useSideBySide();
  const open = state !== "closed";
  const full = state === "full";
  // It stays until it has slid out.
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  // Open from the start, it is simply there. It slides in only when it is opened later.
  const [arrived, setArrived] = useState(open);
  if (!open && arrived) setArrived(false);
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => setMounted(false), SLIDE_MS);
    return () => clearTimeout(timer);
  }, [open]);

  // Whatever floats over the page's corner makes way for the panel while it is open.
  useEffect(() => {
    if (!open) return;
    document.documentElement.dataset.sidePanel = "";
    return () => {
      delete document.documentElement.dataset.sidePanel;
    };
  }, [open]);

  const [dragged, setDragged] = useState(rememberedWidth);
  const [dragging, setDragging] = useState(false);
  const resize = (next: number) => {
    const room = root.current?.clientWidth ?? 0;
    const width = Math.round(Math.max(NARROWEST, Math.min(next, room - NARROWEST)));
    setDragged(width);
    try {
      localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      // It still holds until the page is left.
    }
  };
  const onDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging || !root.current) return;
    resize(root.current.getBoundingClientRect().right - event.clientX);
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const current = event.currentTarget.parentElement?.clientWidth ?? NARROWEST;
    resize(current + (event.key === "ArrowLeft" ? KEY_STEP : -KEY_STEP));
  };

  // The panel covers the page: nothing behind it can be reached.
  const covered = full || (open && !docked);
  const beside = docked && !full;
  const style = {
    // Never so wide that the page has no room left, whatever was dragged on a wider window.
    "--panel-width": dragged ? `min(${dragged}px, 100cqw - ${NARROWEST}px)` : width,
  } as CSSProperties;
  // How far open it is, from 0 to 1, is what moves. A transition on the width itself would also
  // run each time the window is resized, and trail behind it.
  const openness = open ? "[--panel-open:1]" : "[--panel-open:0]";

  return (
    <div
      ref={root}
      style={style}
      data-still={still || undefined}
      className={cn(
        "group/split @container relative flex h-full min-h-0 w-full min-w-0 overflow-hidden",
        dragging && "cursor-col-resize select-none",
      )}
    >
      <div inert={covered} className="h-full min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
        {children}
      </div>
      {/* The room the panel takes from the page. It keeps it while the panel fills the
          window, so nothing behind it reflows. */}
      {docked && (
        <div
          aria-hidden="true"
          className={cn(
            "h-full w-[calc(var(--panel-open)*var(--panel-width))] shrink-0 transition-[--panel-open] duration-300 ease-panel motion-reduce:transition-none",
            STILL,
            openness,
          )}
        />
      )}
      {mounted && (
        <div
          inert={!open}
          data-state={open ? "open" : "closed"}
          className={cn(
            "absolute z-11 overflow-hidden bg-background motion-reduce:transition-none",
            docked
              ? "inset-y-0 right-0 flex w-[calc(var(--panel-open)*(var(--panel-width)+var(--panel-full)*(100%-var(--panel-width))))] justify-end border-l border-input transition-[--panel-open,--panel-full] duration-300 ease-panel"
              : "inset-0 transition-[translate,opacity] duration-300 ease-panel data-[state=closed]:translate-x-6 data-[state=closed]:opacity-0",
            !arrived &&
              (docked ? "starting:[--panel-open:0]" : "starting:translate-x-6 starting:opacity-0"),
            // It grows from its place to the whole window and back.
            STILL,
            docked && openness,
            docked && (full ? "border-l-transparent [--panel-full:1]" : "[--panel-full:0]"),
          )}
        >
          {beside && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize panel"
              tabIndex={0}
              title="Drag to resize"
              className={cn(
                "absolute inset-y-0 -left-px z-12 w-1.5 cursor-col-resize touch-none outline-none transition-colors hover:bg-foreground/25 focus-visible:bg-ring",
                dragging && "bg-foreground/40",
              )}
              onPointerDown={(event) => {
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                setDragging(true);
              }}
              onPointerMove={onDrag}
              onPointerUp={() => setDragging(false)}
              onPointerCancel={() => setDragging(false)}
              onDoubleClick={() => {
                setDragged(null);
                try {
                  localStorage.removeItem(WIDTH_KEY);
                } catch {
                  // Nothing was kept to forget.
                }
              }}
              onKeyDown={onKey}
            />
          )}
          {/* Never narrower than the panel and held to the right edge: it stays where it is
              while the room opens over it, and nothing in it reflows. It covers what the page
              holds to the same edge, such as the toggles in its corner. Past that width it
              follows the room, as it fills the window. */}
          <div className={cn("h-full w-full shrink-0", docked && "min-w-(--panel-width)")}>
            {panel}
          </div>
        </div>
      )}
    </div>
  );
}
