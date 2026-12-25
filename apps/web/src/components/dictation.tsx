import type { ComposerMention } from "@af/core/api-contract";
import { LoaderIcon, MicIcon, SquareIcon } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import { MentionChip } from "@/components/mention-chip";
import { Button } from "@/components/ui/button";
import type { DictationState } from "@/hooks/use-dictation";
import { cn, reducedMotion } from "@/lib/utils";

/** The microphone, which stops the dictation it started. */
export function MicrophoneButton({
  state,
  sending = false,
  disabled = false,
  onStart,
  onStop,
}: {
  state: DictationState;
  /** The send button shows the wait instead. */
  sending?: boolean;
  disabled?: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  const label =
    state === "idle" ? "Dictate" : state === "finishing" ? "Finishing dictation" : "Stop dictation";
  const on = state === "starting" || state === "recording";
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className={
        on
          ? "bg-foreground/10 hover:bg-foreground/15 dark:bg-foreground/15 dark:hover:bg-foreground/20"
          : undefined
      }
      aria-label={label}
      title={label}
      disabled={disabled || state === "finishing"}
      // Keeps the caret in the message, which is where the words go.
      onMouseDown={(event) => event.preventDefault()}
      onClick={on ? onStop : onStart}
    >
      {on ? (
        <SquareIcon className="size-3.5 fill-current" />
      ) : state === "finishing" && !sending ? (
        <LoaderIcon className="animate-spin" />
      ) : (
        <MicIcon />
      )}
    </Button>
  );
}

const BAR = 2;
const PITCH = 5;
/** How long one bar takes to make room for the next: the length of a piece of audio. */
const PIECE_MS = 80;

/**
 * How loud the dictation has been, with silence as dots. It grows out of the microphone's button
 * to the left, and once it fills the row the oldest bars fade out there.
 */
export function Waveform({
  levels,
  className,
}: {
  levels: RefObject<number[]>;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const still = reducedMotion();
    let count = levels.current.length;
    let arrived = performance.now();
    let frame = 0;
    function draw(now: number) {
      frame = requestAnimationFrame(draw);
      if (levels.current.length !== count) {
        count = levels.current.length;
        arrived = now;
      } else if (still) return;
      const { clientWidth: width, clientHeight: height } = element!;
      const scale = window.devicePixelRatio || 1;
      if (element!.width !== Math.round(width * scale)) element!.width = Math.round(width * scale);
      if (element!.height !== Math.round(height * scale))
        element!.height = Math.round(height * scale);
      context!.setTransform(scale, 0, 0, scale, 0, 0);
      context!.clearRect(0, 0, width, height);
      context!.fillStyle = getComputedStyle(element!).color;
      const moved = still ? 1 : Math.min(1, (now - arrived) / PIECE_MS);
      const bars = Math.min(count, Math.ceil(width / PITCH) + 1);
      for (let i = 0; i < bars; i++) {
        const level = levels.current[count - 1 - i]!;
        // The newest bar grows as it comes in.
        const size = Math.max(BAR, level * height * (i === 0 ? moved : 1));
        const x = width - BAR - (i - 1 + moved) * PITCH;
        context!.fillRect(x, (height - size) / 2, BAR, size);
      }
    }
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [levels]);
  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      className={cn(
        "h-5 min-w-0 flex-1 text-muted-foreground [mask-image:linear-gradient(to_right,transparent,black_3rem)]",
        className,
      )}
    />
  );
}

/** The message while words are still coming in: those are italic until they are final. */
export function DictatedText({
  value,
  range: { start, end },
  tokens,
  placeholder,
  live,
  className,
  ref,
  ...props
}: {
  value: string;
  range: { start: number; end: number };
  tokens: ComposerMention[];
  placeholder: string;
  live: boolean;
  ref?: RefObject<HTMLDivElement | null>;
} & Omit<ComponentProps<"div">, "ref">) {
  const own = useRef<HTMLDivElement>(null);
  const box = ref ?? own;
  const caret = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const view = box.current;
    const mark = caret.current;
    if (!view || !mark) return;
    const bottom = mark.offsetTop + mark.offsetHeight + 12;
    if (bottom > view.scrollTop + view.clientHeight) view.scrollTop = bottom - view.clientHeight;
  }, [box, value]);

  function pieces(from: number, to: number) {
    const parts: ReactNode[] = [];
    let at = from;
    for (const token of tokens) {
      const stop = token.index + token.raw.length;
      if (token.index < at || stop > to) continue;
      parts.push(value.slice(at, token.index));
      parts.push(
        <MentionChip
          key={token.index}
          plugin={token.plugin}
          skill={token.skill}
          path={token.title}
        />,
      );
      at = stop;
    }
    parts.push(value.slice(at, to));
    return parts;
  }
  return (
    <div
      ref={box}
      role="textbox"
      aria-multiline="true"
      aria-readonly="true"
      tabIndex={0}
      className={cn(
        className,
        "relative w-full overflow-y-auto wrap-anywhere whitespace-pre-wrap outline-none",
      )}
      {...props}
    >
      {pieces(0, start)}
      <span data-dictated className="text-muted-foreground italic">
        {pieces(start, end)}
        <span
          ref={caret}
          aria-hidden="true"
          className={cn(
            "ml-px inline-block h-[1.1em] w-px translate-y-[0.2em] bg-foreground",
            live ? "motion-safe:animate-blink" : "invisible",
          )}
        />
        {start === end && placeholder}
      </span>
      {pieces(end, value.length)}
    </div>
  );
}
