// Terminal Pong. Run with `pnpm pong` (one player against the computer) or `pnpm pong --two-player`.
import { parseKeys } from "./controls";
import {
  aiMove,
  type GameState,
  HEIGHT,
  movePaddle,
  newGame,
  tick,
  WIDTH,
  WIN_SCORE,
} from "./game";
import { render } from "./render";

const TICK_MS = 1000 / 30;
const out = process.stdout;
const stdin = process.stdin;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  out.write(
    "Usage: pnpm pong [--two-player]\n\n" +
      "One player: W/S or Up/Down move the left paddle against the computer.\n" +
      "Two players: W/S move the left paddle, Up/Down the right one.\n" +
      `First to ${WIN_SCORE} points wins. Space pauses, r restarts, q quits.\n`,
  );
  process.exit(0);
}
if (!stdin.isTTY || !out.isTTY) {
  process.stderr.write("pong needs an interactive terminal.\n");
  process.exit(1);
}

const twoPlayer = args.includes("--two-player");
const options = {
  names: twoPlayer ? { left: "Player 1", right: "Player 2" } : { left: "You", right: "Computer" },
  help: twoPlayer
    ? "W/S: left  Up/Down: right  space: pause  q: quit"
    : "W/S or Up/Down: move  space: pause  q: quit",
};

let state: GameState = newGame();
let paused = false;

// The field plus two lines of names and scores, two borders and a status line.
const needColumns = WIDTH + 2;
const needRows = HEIGHT + 5;

function fits(): boolean {
  return (out.columns ?? needColumns) >= needColumns && (out.rows ?? needRows) >= needRows;
}

function draw(): void {
  if (!fits()) {
    out.write(
      `\x1b[H\x1b[2JMake the terminal at least ${needColumns}x${needRows} to play (q quits).`,
    );
    return;
  }
  out.write("\x1b[H" + render(state, { ...options, paused }).join("\n"));
}

const timer = setInterval(() => {
  // The game holds still while the terminal is too small to show it.
  if (!paused && fits()) {
    if (!twoPlayer) state = aiMove(state, "right");
    state = tick(state);
  }
  draw();
}, TICK_MS);

function quit(): void {
  clearInterval(timer);
  stdin.setRawMode(false);
  stdin.pause();
  // Show the cursor again and leave the alternate screen.
  out.write("\x1b[?25h\x1b[?1049l");
  process.exit(0);
}

stdin.setRawMode(true);
stdin.setEncoding("utf8");
stdin.on("data", (data: string) => {
  for (const action of parseKeys(data, twoPlayer)) {
    switch (action.type) {
      case "move":
        if (!paused && (twoPlayer || action.side === "left")) {
          state = movePaddle(state, action.side, action.delta);
        }
        break;
      case "pause":
        if (!state.winner) paused = !paused;
        break;
      case "restart":
        state = newGame();
        paused = false;
        break;
      case "quit":
        quit();
        return;
    }
  }
  draw();
});
out.on("resize", () => out.write("\x1b[2J"));
process.on("SIGTERM", quit);

// Use the alternate screen and hide the cursor while playing.
out.write("\x1b[?1049h\x1b[?25l\x1b[2J");
draw();
