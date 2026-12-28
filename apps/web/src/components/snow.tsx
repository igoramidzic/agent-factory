import { SnowflakeIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  createSnow,
  drawSnow,
  overSnow,
  resizeSnow,
  scrapeSnow,
  stepSnow,
  stirAir,
  type Ledge,
  type Point,
  type Snow as SnowState,
} from "@/lib/snow";
import { reducedMotion } from "@/lib/utils";

const SNOW_KEY = "agent-factory.snow";
/** About 30 frames a second: plenty for something this slow, at half the work. */
const FRAME = 1000 / 30;

/** The snow as it was left, so it carries on from there when the page is opened again. */
let kept: SnowState | null = null;

/** Whether it snows. It does until turned off, unless this device asks for less motion. */
function useSnowing() {
  const [snowing, setSnowing] = useState(() => {
    try {
      const saved = localStorage.getItem(SNOW_KEY);
      return saved ? saved === "on" : !reducedMotion();
    } catch {
      return false;
    }
  });
  const toggle = () => {
    // Turned off, it is cleared away.
    kept = null;
    setSnowing(!snowing);
    try {
      localStorage.setItem(SNOW_KEY, snowing ? "off" : "on");
    } catch {
      // It still holds until the page is left.
    }
  };
  return [snowing, toggle] as const;
}

/**
 * Snow behind the new chat page, and the button that turns it on and off. `children` go to
 * the button's right, in the page's top corner.
 */
export function Snow({ children }: { children?: ReactNode }) {
  const [snowing, toggle] = useSnowing();
  return (
    <>
      {snowing && <SnowCanvas />}
      <div className="absolute top-2 right-2 z-10 flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Snow"
          aria-pressed={snowing}
          title={snowing ? "Turn snow off" : "Turn snow on"}
          onClick={toggle}
          className={snowing ? "text-foreground" : "text-muted-foreground"}
        >
          <SnowflakeIcon />
        </Button>
        {children}
      </div>
    </>
  );
}

function sameLedges(some: readonly Ledge[], others: readonly Ledge[]) {
  return (
    some.length === others.length &&
    some.every((ledge, i) => {
      const other = others[i]!;
      return (
        ledge.left === other.left &&
        ledge.right === other.right &&
        ledge.top === other.top &&
        ledge.bottom === other.bottom
      );
    })
  );
}

function SnowCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    const page = canvas?.parentElement;
    if (!canvas || !context || !page) return;

    const snow = (kept ??= createSnow(0, 0));
    // Read every frame, since the box grows with its text and slides in from other pages.
    const ledges = (): Ledge[] => {
      const origin = canvas.getBoundingClientRect();
      return Array.from(page.querySelectorAll("[data-snow-ledge]"), (element) => {
        const box = element.getBoundingClientRect();
        return {
          left: box.left - origin.left,
          right: box.right - origin.left,
          top: box.top - origin.top,
          bottom: box.bottom - origin.top,
        };
      }).filter((ledge) => ledge.right > ledge.left);
    };

    let color = getComputedStyle(canvas).color;
    const draw = (on: Ledge[]) => {
      // Resizing the canvas resets its colour.
      context.fillStyle = color;
      drawSnow(context, snow, on);
    };

    let sized = false;
    const resize = () => {
      const { clientWidth: width, clientHeight: height } = canvas;
      // Kept snow may already fit, but a new canvas still has to be set up.
      if (sized && width === snow.width && height === snow.height) return;
      sized = true;
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      resizeSnow(snow, width, height);
      // A new size wipes the canvas, after this frame's drawing is done. Left to the next one, it
      // would flicker for as long as the window is being resized.
      draw(ledges());
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    // The page hears the pointer, since the canvas lies behind everything and takes no clicks.
    let pointer: Point | null = null;
    let reached: Point | null = null;
    const pointAt = (event: MouseEvent): Point => {
      const origin = canvas.getBoundingClientRect();
      return { x: event.clientX - origin.left, y: event.clientY - origin.top };
    };
    const move = (event: PointerEvent) => {
      pointer = pointAt(event);
      reached ??= pointer;
    };
    // Dragging through the snow with the button down would select the page's text.
    const press = (event: MouseEvent) => {
      const control =
        event.target instanceof Element &&
        event.target.closest("a, button, input, textarea, [contenteditable]");
      if (!control && overSnow(snow, ledges(), pointAt(event))) event.preventDefault();
    };
    const leave = () => {
      pointer = reached = null;
    };
    page.addEventListener("pointermove", move);
    page.addEventListener("pointerleave", leave);
    page.addEventListener("mousedown", press);

    let last = performance.now();
    let colored = last;
    let lay: Ledge[] = [];
    // The browser stops asking for frames while the tab is hidden, so it costs nothing there.
    let request = requestAnimationFrame(function frame(now) {
      request = requestAnimationFrame(frame);
      const on = ledges();
      // A little early is on time: screens rarely refresh at an exact multiple. While the box
      // moves, as it does with the sidebar, every frame counts, or its snow would trail behind.
      if (now - last < FRAME - 4 && sameLedges(on, lay)) return;
      lay = on;
      const seconds = Math.min(Math.max(0, now - last) / 1000, 0.1);
      last = now;
      // Follows a change of theme.
      if (now - colored > 500) {
        colored = now;
        color = getComputedStyle(canvas).color;
      }
      // Only while it moves, so snow can settle around a pointer left resting there.
      if (pointer && reached && pointer !== reached) {
        stirAir(snow, reached, pointer, seconds);
        scrapeSnow(snow, on, reached, pointer, seconds);
        reached = pointer;
      }
      stepSnow(snow, on, seconds);
      draw(on);
    });
    return () => {
      cancelAnimationFrame(request);
      observer.disconnect();
      page.removeEventListener("pointermove", move);
      page.removeEventListener("pointerleave", leave);
      page.removeEventListener("mousedown", press);
    };
  }, []);
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      // As wide as the window, whatever the sidebar beside the page takes of it. The sidebar then
      // slides over snow that stays where it is, and nothing is resized along the way.
      className="pointer-events-none absolute inset-y-0 right-0 h-full w-screen max-w-none text-foreground/20 dark:text-foreground/60"
    />
  );
}
