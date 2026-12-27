import { SnowflakeIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  createSnow,
  drawSnow,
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

function SnowCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    const page = canvas?.parentElement;
    if (!canvas || !context || !page) return;

    const snow = (kept ??= createSnow(0, 0));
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
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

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

    // The page hears the pointer, since the canvas lies behind everything and takes no clicks.
    let pointer: Point | null = null;
    let reached: Point | null = null;
    const move = (event: PointerEvent) => {
      const origin = canvas.getBoundingClientRect();
      pointer = { x: event.clientX - origin.left, y: event.clientY - origin.top };
      reached ??= pointer;
    };
    const leave = () => {
      pointer = reached = null;
    };
    page.addEventListener("pointermove", move);
    page.addEventListener("pointerleave", leave);

    let last = performance.now();
    let color = "";
    let colored = -Infinity;
    // The browser stops asking for frames while the tab is hidden, so it costs nothing there.
    let request = requestAnimationFrame(function frame(now) {
      request = requestAnimationFrame(frame);
      // A little early is on time: screens rarely refresh at an exact multiple.
      if (now - last < FRAME - 4) return;
      const seconds = Math.min((now - last) / 1000, 0.1);
      last = now;
      // Follows a change of theme. Resizing the canvas also resets its colour.
      if (now - colored > 500) {
        colored = now;
        color = getComputedStyle(canvas).color;
      }
      context.fillStyle = color;
      const on = ledges();
      // Only while it moves, so snow can settle around a pointer left resting there.
      if (pointer && reached && pointer !== reached) {
        stirAir(snow, reached, pointer, seconds);
        scrapeSnow(snow, on, reached, pointer, seconds);
        reached = pointer;
      }
      stepSnow(snow, on, seconds);
      drawSnow(context, snow, on);
    });
    return () => {
      cancelAnimationFrame(request);
      observer.disconnect();
      page.removeEventListener("pointermove", move);
      page.removeEventListener("pointerleave", leave);
    };
  }, []);
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 size-full text-foreground/20 dark:text-foreground/60"
    />
  );
}
