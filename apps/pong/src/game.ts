// Pure Pong rules: no I/O, no timers, so every rule can be tested by stepping the state by hand.

export const WIDTH = 60;
// Small enough that the whole screen fits an 80x24 terminal.
export const HEIGHT = 18;
export const PADDLE_HEIGHT = 4;
export const LEFT_PADDLE_X = 1;
export const RIGHT_PADDLE_X = WIDTH - 2;
export const WIN_SCORE = 7;

/** Rows a paddle moves per key press. */
export const PADDLE_STEP = 1;
/** Ball speed along x when served, in columns per tick. */
export const SERVE_SPEED_X = 0.8;
/** Largest vertical speed of a serve, in rows per tick. */
export const SERVE_SPEED_Y = 0.4;
/** Largest vertical speed after a paddle hit; edge hits leave at the steepest angle. */
export const MAX_SPEED_Y = 0.8;
/** Each paddle hit multiplies the horizontal speed by this, up to MAX_SPEED_X. */
export const SPEEDUP = 1.05;
export const MAX_SPEED_X = 1.5;
/** Rows per tick the computer paddle can move; below MAX_SPEED_Y so it can be beaten. */
export const AI_SPEED = 0.35;

export type Side = "left" | "right";

export interface Ball {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
}

export interface GameState {
  readonly ball: Ball;
  /** Top row of each paddle. */
  readonly paddles: Readonly<Record<Side, number>>;
  readonly scores: Readonly<Record<Side, number>>;
  readonly winner: Side | null;
}

/** Returns a number in [0, 1), like Math.random. */
export type Random = () => number;

const CENTER_PADDLE = (HEIGHT - PADDLE_HEIGHT) / 2;

export function serve(towards: Side, random: Random): Ball {
  return {
    x: (WIDTH - 1) / 2,
    y: (HEIGHT - 1) / 2,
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

function clampPaddle(y: number): number {
  return Math.min(Math.max(y, 0), HEIGHT - PADDLE_HEIGHT);
}

/** Moves a paddle by `delta` rows, keeping it on the field. */
export function movePaddle(state: GameState, side: Side, delta: number): GameState {
  if (state.winner) return state;
  return {
    ...state,
    paddles: { ...state.paddles, [side]: clampPaddle(state.paddles[side] + delta) },
  };
}

/** Moves the computer's paddle one tick towards where it wants to be. */
export function aiMove(state: GameState, side: Side): GameState {
  const { ball } = state;
  const middle = (WIDTH - 1) / 2;
  const approaching =
    side === "left" ? ball.vx < 0 && ball.x < middle : ball.vx > 0 && ball.x > middle;
  // Follow the ball once it comes into this half; drift back to the middle otherwise.
  const targetTop = approaching ? ball.y - (PADDLE_HEIGHT - 1) / 2 : CENTER_PADDLE;
  const delta = Math.max(-AI_SPEED, Math.min(AI_SPEED, targetTop - state.paddles[side]));
  return movePaddle(state, side, delta);
}

/**
 * Where the ball meets a paddle, as an offset from the paddle's middle in [-1, 1],
 * or null when it misses.
 */
function hitOffset(paddleTop: number, y: number): number | null {
  // A paddle covers its rows plus half a row either side, matching how the ball is drawn.
  if (y < paddleTop - 0.5 || y > paddleTop + PADDLE_HEIGHT - 0.5) return null;
  const middle = paddleTop + (PADDLE_HEIGHT - 1) / 2;
  return Math.max(-1, Math.min(1, (y - middle) / (PADDLE_HEIGHT / 2)));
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

  if (y < 0) {
    y = -y;
    vy = -vy;
  } else if (y > HEIGHT - 1) {
    y = 2 * (HEIGHT - 1) - y;
    vy = -vy;
  }

  // The ball bounces when it crosses the column just in front of a paddle.
  const leftFace = LEFT_PADDLE_X + 1;
  const rightFace = RIGHT_PADDLE_X - 1;
  if (ball.vx < 0 && ball.x >= leftFace && x < leftFace) {
    const crossY = ball.y + (y - ball.y) * ((ball.x - leftFace) / (ball.x - x));
    const offset = hitOffset(paddles.left, crossY);
    if (offset !== null) {
      return { ...state, ball: bounceOffPaddle(ball, 2 * leftFace - x, y, offset) };
    }
  } else if (ball.vx > 0 && ball.x <= rightFace && x > rightFace) {
    const crossY = ball.y + (y - ball.y) * ((rightFace - ball.x) / (x - ball.x));
    const offset = hitOffset(paddles.right, crossY);
    if (offset !== null) {
      return { ...state, ball: bounceOffPaddle(ball, 2 * rightFace - x, y, offset) };
    }
  }

  if (x < 0) return score(state, "right", random);
  if (x > WIDTH - 1) return score(state, "left", random);
  return { ...state, ball: { x, y, vx: ball.vx, vy } };
}
