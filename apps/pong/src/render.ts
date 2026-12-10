import {
  type GameState,
  HEIGHT,
  LEFT_PADDLE_X,
  PADDLE_HEIGHT,
  RIGHT_PADDLE_X,
  WIDTH,
} from "./game";

export const PADDLE_CHAR = "█";
export const BALL_CHAR = "O";
export const NET_CHAR = ":";

export interface RenderOptions {
  /** Labels shown above each player's score. */
  readonly names: { readonly left: string; readonly right: string };
  readonly paused: boolean;
  /** Key hints shown under the field. */
  readonly help: string;
}

function center(text: string, width: number): string {
  const pad = Math.max(0, width - text.length);
  const left = Math.floor(pad / 2);
  return " ".repeat(left) + text + " ".repeat(pad - left);
}

function drawPaddle(grid: string[][], column: number, top: number): void {
  const first = Math.round(top);
  for (let row = first; row < first + PADDLE_HEIGHT; row++) {
    const line = grid[row];
    if (line) line[column] = PADDLE_CHAR;
  }
}

/** Draws the field as lines of text, WIDTH + 2 characters wide including the border. */
export function render(state: GameState, options: RenderOptions): string[] {
  const grid: string[][] = Array.from({ length: HEIGHT }, (_, row) =>
    Array.from({ length: WIDTH }, (_, column) =>
      column === Math.floor(WIDTH / 2) && row % 2 === 0 ? NET_CHAR : " ",
    ),
  );
  drawPaddle(grid, LEFT_PADDLE_X, state.paddles.left);
  drawPaddle(grid, RIGHT_PADDLE_X, state.paddles.right);
  if (!state.winner) {
    const row = Math.min(Math.max(Math.round(state.ball.y), 0), HEIGHT - 1);
    const column = Math.min(Math.max(Math.round(state.ball.x), 0), WIDTH - 1);
    const line = grid[row];
    if (line) line[column] = BALL_CHAR;
  }

  const half = Math.floor((WIDTH + 2) / 2);
  const rest = WIDTH + 2 - half;
  const names = center(options.names.left, half) + center(options.names.right, rest);
  const scores = center(String(state.scores.left), half) + center(String(state.scores.right), rest);
  const border = "+" + "-".repeat(WIDTH) + "+";

  let status = options.help;
  if (state.winner) {
    status = `${options.names[state.winner]} wins!  r: play again  q: quit`;
  } else if (options.paused) {
    status = "Paused  space: resume  q: quit";
  }

  return [
    names,
    scores,
    border,
    ...grid.map((line) => "|" + line.join("") + "|"),
    border,
    center(status, WIDTH + 2),
  ];
}
