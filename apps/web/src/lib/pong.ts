// Pong rules: no DOM, no timers, so every rule can be tested by stepping the state by hand.
// Distances are in field units; the page scales the field to fit. Speeds are per tick.

export const WIDTH = 80;
export const HEIGHT = 50;
export const PADDLE_HEIGHT = 10;
export const PADDLE_WIDTH = 1.5;
/** Gap between each paddle and its end of the field. */
export const PADDLE_MARGIN = 2;
export const BALL_SIZE = 1.5;
export const WIN_SCORE = 7;

/** Ticks per second the page runs the game at. */
export const TICKS_PER_SECOND = 60;
/** How far a paddle moves per tick while its key is held. */
export const PADDLE_SPEED = 0.9;
export const SERVE_SPEED_X = 0.7;
/** Largest vertical speed of a serve. */
export const SERVE_SPEED_Y = 0.35;
/** Largest vertical speed after a paddle hit; edge hits leave at the steepest angle. */
export const MAX_SPEED_Y = 0.9;
/** Each paddle hit multiplies the horizontal speed by this, up to MAX_SPEED_X. */
export const SPEEDUP = 1.05;
export const MAX_SPEED_X = 1.6;
/** How far the computer's paddle moves per tick; below MAX_SPEED_Y so it can be beaten. */
export const AI_SPEED = 0.55;

const BALL_RADIUS = BALL_SIZE / 2;
/** Where the ball's centre is when it touches each paddle's face. */
const LEFT_FACE = PADDLE_MARGIN + PADDLE_WIDTH + BALL_RADIUS;
const RIGHT_FACE = WIDTH - PADDLE_MARGIN - PADDLE_WIDTH - BALL_RADIUS;
const CENTER_PADDLE = (HEIGHT - PADDLE_HEIGHT) / 2;

export type Side = "left" | "right";
/** -1 moves a paddle up, 1 down, 0 leaves it. */
export type Direction = -1 | 0 | 1;

export interface Ball {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
}

export interface GameState {
  readonly ball: Ball;
  /** Top edge of each paddle. */
  readonly paddles: Readonly<Record<Side, number>>;
  readonly scores: Readonly<Record<Side, number>>;
  readonly winner: Side | null;
}

/** Returns a number in [0, 1), like Math.random. */
export type Random = () => number;

export function serve(towards: Side, random: Random): Ball {
  return {
    x: WIDTH / 2,
    y: HEIGHT / 2,
    vx: towards === "left" ? -SERVE_SPEED_X : SERVE_SPEED_X,
    vy: (random() * 2 - 1) * SERVE_SPEED_Y,
  };
}

export function newGame(random: Random = Math.random): GameState {
  return {
    ball: serve(random() < 0.5 ? "left" : "right", random),
    paddles: { left: CENTER_PADDLE, right: CENTER_PADDLE },
    scores: { left: 0, right: 0 },
    winner: null,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Moves a paddle by `delta`, keeping it on the field. */
export function movePaddle(state: GameState, side: Side, delta: number): GameState {
  if (state.winner) return state;
  const top = clamp(state.paddles[side] + delta, 0, HEIGHT - PADDLE_HEIGHT);
  return { ...state, paddles: { ...state.paddles, [side]: top } };
}

/** Moves a paddle so its middle is at `y`, as far as the field allows. */
export function centerPaddleAt(state: GameState, side: Side, y: number): GameState {
  return movePaddle(state, side, y - PADDLE_HEIGHT / 2 - state.paddles[side]);
}

/** Moves the computer's paddle one tick towards where it wants to be. */
export function aiMove(state: GameState, side: Side): GameState {
  const { ball } = state;
  const middle = WIDTH / 2;
  const approaching =
    side === "left" ? ball.vx < 0 && ball.x < middle : ball.vx > 0 && ball.x > middle;
  // Follow the ball once it comes into this half; drift back to the middle otherwise.
  const target = approaching ? ball.y - PADDLE_HEIGHT / 2 : CENTER_PADDLE;
  return movePaddle(state, side, clamp(target - state.paddles[side], -AI_SPEED, AI_SPEED));
}

/**
 * Where the ball meets a paddle, as an offset from the paddle's middle in [-1, 1],
 * or null when it misses.
 */
function hitOffset(paddleTop: number, y: number): number | null {
  if (y < paddleTop - BALL_RADIUS || y > paddleTop + PADDLE_HEIGHT + BALL_RADIUS) return null;
  const middle = paddleTop + PADDLE_HEIGHT / 2;
  return clamp((y - middle) / (PADDLE_HEIGHT / 2), -1, 1);
}

function bounceOffPaddle(ball: Ball, x: number, y: number, offset: number): Ball {
  const speedX = Math.min(Math.abs(ball.vx) * SPEEDUP, MAX_SPEED_X);
  return { x, y, vx: ball.vx < 0 ? speedX : -speedX, vy: offset * MAX_SPEED_Y };
}

function score(state: GameState, scorer: Side, random: Random): GameState {
  const scores = { ...state.scores, [scorer]: state.scores[scorer] + 1 };
  const winner = scores[scorer] >= WIN_SCORE ? scorer : null;
  // The player who conceded receives the next serve.
  const ball = serve(scorer === "left" ? "right" : "left", random);
  return { ...state, ball, scores, winner };
}

/** Advances the ball by one tick: walls, paddles and scoring. */
export function tick(state: GameState, random: Random = Math.random): GameState {
  if (state.winner) return state;
  const { ball, paddles } = state;
  const x = ball.x + ball.vx;
  let y = ball.y + ball.vy;
  let vy = ball.vy;

  if (y < BALL_RADIUS) {
    y = 2 * BALL_RADIUS - y;
    vy = -vy;
  } else if (y > HEIGHT - BALL_RADIUS) {
    y = 2 * (HEIGHT - BALL_RADIUS) - y;
    vy = -vy;
  }

  // The ball bounces when its centre crosses the line where it would touch a paddle.
  if (ball.vx < 0 && ball.x >= LEFT_FACE && x < LEFT_FACE) {
    const crossY = ball.y + (y - ball.y) * ((ball.x - LEFT_FACE) / (ball.x - x));
    const offset = hitOffset(paddles.left, crossY);
    if (offset !== null) {
      return { ...state, ball: bounceOffPaddle(ball, 2 * LEFT_FACE - x, y, offset) };
    }
  } else if (ball.vx > 0 && ball.x <= RIGHT_FACE && x > RIGHT_FACE) {
    const crossY = ball.y + (y - ball.y) * ((RIGHT_FACE - ball.x) / (x - ball.x));
    const offset = hitOffset(paddles.right, crossY);
    if (offset !== null) {
      return { ...state, ball: bounceOffPaddle(ball, 2 * RIGHT_FACE - x, y, offset) };
    }
  }

  if (x < 0) return score(state, "right", random);
  if (x > WIDTH) return score(state, "left", random);
  return { ...state, ball: { x, y, vx: ball.vx, vy } };
}

export interface Input {
  readonly left: Direction;
  readonly right: Direction;
}

/** One tick of play: the players' paddles, the computer's when it plays, then the ball. */
export function step(
  state: GameState,
  input: Input,
  twoPlayer: boolean,
  random: Random = Math.random,
): GameState {
  let next = movePaddle(state, "left", input.left * PADDLE_SPEED);
  next = twoPlayer ? movePaddle(next, "right", input.right * PADDLE_SPEED) : aiMove(next, "right");
  return tick(next, random);
}

/**
 * Which way each paddle is pushed by the keys held down (KeyboardEvent.code values).
 * W/S move the left paddle; the arrows move the right one with two players, the left one otherwise.
 */
export function inputFromKeys(held: ReadonlySet<string>, twoPlayer: boolean): Input {
  const direction = (up: boolean, down: boolean): Direction => (up === down ? 0 : up ? -1 : 1);
  const w = held.has("KeyW");
  const s = held.has("KeyS");
  const up = held.has("ArrowUp");
  const down = held.has("ArrowDown");
  if (twoPlayer) return { left: direction(w, s), right: direction(up, down) };
  return { left: direction(w || up, s || down), right: 0 };
}

/** Keys the game uses, so the page can keep them from scrolling. */
export const GAME_KEYS = new Set(["KeyW", "KeyS", "ArrowUp", "ArrowDown", "Space", "KeyR"]);
