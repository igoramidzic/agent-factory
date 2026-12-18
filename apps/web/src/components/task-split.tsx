import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useSideBySide, type PanelState } from "@/hooks/use-changes";

const SLIDE_MS = 200;
const PAGE = "64rem";
// Half the window, with its gap to the window's edge.
const WIDTH = "clamp(26rem, 50cqw - 1.5rem, 72rem)";
/** The page's own padding above its content, in pixels. */
const PAGE_PADDING = 24;
const TAKEN = "(var(--panel-width) + 1.5rem)";

// Where the page sits with the panel closed: centered.
const CENTERED = `max(0px, (100cqw - ${PAGE}) / 2)`;
// With it open: only as far left as the panel needs, then narrower.
const BESIDE = `max(0px, min(${CENTERED}, 100cqw - ${PAGE} - ${TAKEN}))`;

/**
 * A page with a panel to its right, such as a task and its changes. Opening it moves the page over to make
 * room, with the panel riding along on its right edge, level with the progress bar:
 * --panel-open eases from 0 to 1, and everything follows it. --panel-full does the
 * same from there to a panel that fills the window, with the page, at the width it
 * has, pushed out to the left. The page scrolls as ever. The panel stays in view
 * and scrolls by itself. Where there is no room for both, it slides over the page.
 * A page without a task's progress bar has the panel start level with its content.
 */
export function TaskSplit({
  state,
  panel,
  width = WIDTH,
  children,
}: {
  state: PanelState;
  panel: ReactNode;
  /** How wide the panel is beside the page. Half the window unless given. */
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

  // With the page out of sight, its scrollbar would move nothing anyone can see. The
  // panel takes the room kept for it, and the site header keeps its contents in place.
  const covered = full || (open && !docked);
  useLayoutEffect(() => {
    if (!covered) return;
    const page = document.documentElement;
    page.style.setProperty("--scrollbar", `${window.innerWidth - page.clientWidth}px`);
    page.style.overflow = "hidden";
    page.style.scrollbarGutter = "auto";
    return () => {
      for (const name of ["--scrollbar", "overflow", "scrollbar-gutter"])
        page.style.removeProperty(name);
    };
  }, [covered]);

  useLayoutEffect(() => {
    const split = root.current;
    const progress = split?.querySelector<HTMLElement>("[data-slot=task-progress]");
    const history = split?.querySelector<HTMLElement>("[data-slot=task-history]");
    if (!mounted || !docked || !split) return;
    const measure = () => {
      const top = split.getBoundingClientRect().top;
      // The bar sticks to the header, so ask what follows it where it belongs.
      const above =
        progress && history
          ? history.getBoundingClientRect().top - progress.offsetHeight - top
          : PAGE_PADDING;
      split.style.setProperty("--above", `${above}px`);
      split.style.setProperty("--panel-top", `${top + above}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [document.body, split, progress, history])
      if (element) observer.observe(element);
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [mounted, docked]);

  const style = {
    "--panel-width": width,
    "--panel-open": open && docked ? 1 : 0,
    "--panel-full": full && docked ? 1 : 0,
    "--stuck": "calc(var(--header-height) - 1px)",
  } as CSSProperties;

  return (
    // Clipped so the closed panel, past the page's edge, adds no scroll.
    <div className="@container overflow-x-clip">
      <div
        ref={root}
        style={style}
        className="transition-[--panel-open,--panel-full] duration-200 ease-out motion-reduce:transition-none"
      >
        <div
          style={{
            width: `min(${PAGE}, 100cqw - ${TAKEN} * var(--panel-open))`,
            marginLeft: `calc(${CENTERED} + (${BESIDE} - ${CENTERED}) * var(--panel-open) - (${BESIDE} + min(${PAGE}, 100cqw - ${TAKEN})) * var(--panel-full))`,
          }}
          className="relative"
        >
          <div inert={covered}>{children}</div>
          {mounted &&
            (docked ? (
              // The page's own padding is the gap before it.
              <div
                style={{
                  width:
                    "calc(var(--panel-width) + (100cqw - var(--panel-width)) * var(--panel-full))",
                  // Through the room the page leaves under its last row, so the panel
                  // stays put at the end of the page instead of being pushed up by it.
                  bottom: "calc(-1 * var(--page-end, 0px))",
                }}
                className="pointer-events-none absolute top-0 left-full z-11"
              >
                <div
                  inert={!open}
                  data-state={open ? "open" : "closed"}
                  style={{
                    // Under the header's border when it fills the window, on it otherwise.
                    top: "calc(var(--stuck) + 1px * var(--panel-full))",
                    marginTop: "calc(var(--above, 0px) * (1 - var(--panel-full)))",
                    height:
                      "calc(100dvh - var(--stuck) - 1px * var(--panel-full) - (max(0px, var(--panel-top, 0px) - var(--stuck)) + 1.5rem) * (1 - var(--panel-full)))",
                  }}
                  className="pointer-events-auto sticky transition-[opacity,translate] duration-200 ease-out data-[state=closed]:translate-x-4 data-[state=closed]:opacity-0 motion-reduce:transition-none starting:translate-x-4 starting:opacity-0"
                >
                  {panel}
                </div>
              </div>
            ) : (
              <div
                inert={!open}
                data-state={open ? "open" : "closed"}
                className="fixed inset-x-0 top-(--header-height) bottom-0 z-11 transition-[translate] duration-200 ease-out data-[state=closed]:translate-x-full motion-reduce:transition-none starting:translate-x-full"
              >
                {panel}
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
