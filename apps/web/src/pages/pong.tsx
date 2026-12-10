import { PauseIcon, PlayIcon, RotateCcwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Page, PageHeader } from "@/components/layout/page";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  BALL_SIZE,
  centerPaddleAt,
  GAME_KEYS,
  type GameState,
  HEIGHT,
  inputFromKeys,
  newGame,
  PADDLE_HEIGHT,
  PADDLE_MARGIN,
  PADDLE_WIDTH,
  type Side,
  step,
  TICKS_PER_SECOND,
  WIDTH,
  WIN_SCORE,
} from "@/lib/pong";

/** Canvas pixels per field unit, before the device pixel ratio. */
const SCALE = 10;
const TICK_MS = 1000 / TICKS_PER_SECOND;

type Mode = "computer" | "two";

/** Keys typed into a field or a menu are not meant for the game. */
function belongsElsewhere(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.closest("input, textarea, select, [role=dialog], [role=menu], [role=listbox]")) {
    return true;
  }
  // Space and Enter press a focused button or tab; let them.
  return event.code === "Space" && target.closest("button, a, [role=tab]") !== null;
}

function draw(canvas: HTMLCanvasElement, state: GameState): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const style = getComputedStyle(canvas);
  const scale = canvas.width / WIDTH;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = style.color;

  // Net and scores sit behind the play, faded.
  ctx.globalAlpha = 0.2;
  for (let y = 0.5; y < HEIGHT; y += 2.5) ctx.fillRect(WIDTH / 2 - 0.2, y, 0.4, 1.25);
  ctx.font = `600 7px ${style.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(String(state.scores.left), WIDTH / 4, 3);
  ctx.fillText(String(state.scores.right), (WIDTH * 3) / 4, 3);

  ctx.globalAlpha = 1;
  ctx.fillRect(PADDLE_MARGIN, state.paddles.left, PADDLE_WIDTH, PADDLE_HEIGHT);
  ctx.fillRect(
    WIDTH - PADDLE_MARGIN - PADDLE_WIDTH,
    state.paddles.right,
    PADDLE_WIDTH,
    PADDLE_HEIGHT,
  );
  if (!state.winner) {
    const { x, y } = state.ball;
    ctx.fillRect(x - BALL_SIZE / 2, y - BALL_SIZE / 2, BALL_SIZE, BALL_SIZE);
  }
}

export function PongPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const game = useRef<GameState>(newGame());
  const pausedRef = useRef(false);
  const [mode, setMode] = useState<Mode>("computer");
  const [paused, setPaused] = useState(false);
  const [winner, setWinner] = useState<Side | null>(null);
  const twoPlayer = mode === "two";

  const restart = useCallback(() => {
    game.current = newGame();
    pausedRef.current = false;
    setPaused(false);
    setWinner(null);
  }, []);

  const togglePause = useCallback(() => {
    if (game.current.winner) return;
    pausedRef.current = !pausedRef.current;
    setPaused(pausedRef.current);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = WIDTH * SCALE * ratio;
    canvas.height = HEIGHT * SCALE * ratio;

    restart();
    const held = new Set<string>();
    const onKeyDown = (event: KeyboardEvent) => {
      if (!GAME_KEYS.has(event.code) || belongsElsewhere(event)) return;
      event.preventDefault();
      if (event.code === "Space") {
        if (!event.repeat) togglePause();
      } else if (event.code === "KeyR") {
        if (!event.repeat) restart();
      } else {
        held.add(event.code);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => held.delete(event.code);
    // A key let go while the window is in the background never sends keyup.
    const onBlur = () => held.clear();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    let frame = 0;
    let last = performance.now();
    let pending = 0;
    const loop = (now: number) => {
      // Cap the catch-up after the tab was hidden, so play resumes instead of jumping ahead.
      pending += Math.min(now - last, 250);
      last = now;
      while (pending >= TICK_MS) {
        pending -= TICK_MS;
        if (!pausedRef.current) {
          const before = game.current;
          game.current = step(before, inputFromKeys(held, twoPlayer), twoPlayer);
          if (game.current.winner !== before.winner) setWinner(game.current.winner);
        }
      }
      draw(canvas, game.current);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [twoPlayer, restart, togglePause]);

  // The mouse or a finger on the field moves the left paddle.
  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (pausedRef.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const y = ((event.clientY - rect.top) / rect.height) * HEIGHT;
    game.current = centerPaddleAt(game.current, "left", y);
  };

  const names = twoPlayer
    ? { left: "Left player", right: "Right player" }
    : { left: "You", right: "The computer" };
  let status = `First to ${WIN_SCORE} wins.`;
  if (winner) status = `${names[winner]} ${winner === "left" && !twoPlayer ? "win" : "wins"}!`;
  else if (paused) status = "Paused.";

  return (
    <Page>
      <PageHeader
        title="Pong"
        description={status}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={togglePause} disabled={winner !== null}>
              {paused ? (
                <PlayIcon data-icon="inline-start" />
              ) : (
                <PauseIcon data-icon="inline-start" />
              )}
              {paused ? "Resume" : "Pause"}
            </Button>
            <Button variant="outline" size="sm" onClick={restart}>
              <RotateCcwIcon data-icon="inline-start" />
              Restart
            </Button>
          </>
        }
      />

      <Tabs value={mode} onValueChange={(value) => setMode(value as Mode)} className="-mt-2">
        <TabsList variant="line" className="w-full justify-start border-b px-0">
          <TabsTrigger value="computer" className="flex-none px-2 first:pl-0">
            Against the computer
          </TabsTrigger>
          <TabsTrigger value="two" className="flex-none px-2">
            Two players
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="bg-card ring-1 ring-foreground/10">
        <canvas
          ref={canvasRef}
          aria-label={`Pong: ${status}`}
          role="img"
          onPointerMove={onPointerMove}
          className="aspect-[8/5] w-full touch-none text-foreground"
        />
      </div>

      <p className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        {twoPlayer ? (
          <>
            <span>
              Left: <Kbd>W</Kbd> <Kbd>S</Kbd>
            </span>
            <span>
              Right: <Kbd>↑</Kbd> <Kbd>↓</Kbd>
            </span>
          </>
        ) : (
          <span>
            Move: <Kbd>W</Kbd> <Kbd>S</Kbd> or <Kbd>↑</Kbd> <Kbd>↓</Kbd>, or the mouse
          </span>
        )}
        <span>
          Pause: <Kbd>Space</Kbd>
        </span>
        <span>
          Restart: <Kbd>R</Kbd>
        </span>
      </p>
    </Page>
  );
}
