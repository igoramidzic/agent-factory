import { describe, expect, it } from "vitest";
import {
  AI_SPEED,
  aiMove,
  BALL_SIZE,
  centerPaddleAt,
  type GameState,
  HEIGHT,
  inputFromKeys,
  MAX_SPEED_X,
  MAX_SPEED_Y,
  movePaddle,
  newGame,
  PADDLE_HEIGHT,
  PADDLE_MARGIN,
  PADDLE_SPEED,
  PADDLE_WIDTH,
  SERVE_SPEED_X,
  step,
  tick,
  WIDTH,
  WIN_SCORE,
} from "../src/lib/pong";

const half = () => 0.5;
const MIDDLE = (HEIGHT - PADDLE_HEIGHT) / 2;
/** Where the ball's centre touches the left paddle. */
const LEFT_FACE = PADDLE_MARGIN + PADDLE_WIDTH + BALL_SIZE / 2;
const RIGHT_FACE = WIDTH - LEFT_FACE;

function withBall(ball: GameState["ball"], paddles = { left: MIDDLE, right: MIDDLE }): GameState {
  return { ...newGame(half), ball, paddles };
}

/** Small deterministic generator so long games play out the same way every run. */
function seeded(seed: number) {
  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
    return seed / 2 ** 31;
  };
}

describe("newGame", () => {
  it("starts with the ball in the middle and no score", () => {
    const state = newGame(half);
    expect(state.ball).toMatchObject({ x: WIDTH / 2, y: HEIGHT / 2 });
    expect(Math.abs(state.ball.vx)).toBe(SERVE_SPEED_X);
    expect(state.paddles).toEqual({ left: MIDDLE, right: MIDDLE });
    expect(state.scores).toEqual({ left: 0, right: 0 });
    expect(state.winner).toBeNull();
  });
});

describe("paddles", () => {
  it("stay on the field", () => {
    const state = newGame(half);
    expect(movePaddle(state, "left", -HEIGHT).paddles.left).toBe(0);
    expect(movePaddle(state, "left", HEIGHT).paddles.left).toBe(HEIGHT - PADDLE_HEIGHT);
  });

  it("can be centred on a point", () => {
    expect(centerPaddleAt(newGame(half), "left", 20).paddles.left).toBe(20 - PADDLE_HEIGHT / 2);
    expect(centerPaddleAt(newGame(half), "left", 1).paddles.left).toBe(0);
  });
});

describe("tick", () => {
  it("moves the ball by its velocity", () => {
    const state = tick(withBall({ x: 20, y: 10, vx: 0.5, vy: 0.25 }));
    expect(state.ball).toEqual({ x: 20.5, y: 10.25, vx: 0.5, vy: 0.25 });
  });

  it("bounces off the top and bottom walls", () => {
    expect(tick(withBall({ x: 20, y: 1, vx: 0.5, vy: -0.5 })).ball.vy).toBe(0.5);
    const bottom = tick(withBall({ x: 20, y: HEIGHT - 1, vx: 0.5, vy: 0.5 })).ball;
    expect(bottom.vy).toBe(-0.5);
    expect(bottom.y).toBeLessThanOrEqual(HEIGHT - BALL_SIZE / 2);
  });

  it("bounces off a paddle and speeds up", () => {
    const state = tick(withBall({ x: LEFT_FACE + 0.5, y: HEIGHT / 2, vx: -1, vy: 0 }));
    expect(state.ball.vx).toBeGreaterThan(1);
    expect(state.ball.x).toBeGreaterThanOrEqual(LEFT_FACE);
    expect(state.ball.vy).toBe(0);
    expect(state.scores).toEqual({ left: 0, right: 0 });
  });

  it("sends edge hits off at a steep angle", () => {
    const state = tick(withBall({ x: RIGHT_FACE - 0.5, y: MIDDLE, vx: 1, vy: 0 }));
    expect(state.ball.vx).toBeLessThan(0);
    expect(state.ball.vy).toBe(-MAX_SPEED_Y);
  });

  it("caps the horizontal speed", () => {
    const ball = { x: LEFT_FACE + 1, y: HEIGHT / 2, vx: -MAX_SPEED_X, vy: 0 };
    expect(tick(withBall(ball)).ball.vx).toBe(MAX_SPEED_X);
  });

  it("lets the ball past a paddle that is out of the way and scores", () => {
    let state = withBall({ x: LEFT_FACE + 0.5, y: 2, vx: -1, vy: 0 });
    state = tick(state);
    expect(state.ball.vx).toBe(-1);
    for (let i = 0; i < 4; i++) state = tick(state);
    expect(state.scores).toEqual({ left: 0, right: 1 });
    // The player who conceded is served to.
    expect(state.ball.vx).toBeLessThan(0);
    expect(state.ball.x).toBe(WIDTH / 2);
  });

  it("ends the game at the winning score", () => {
    const start = withBall({ x: WIDTH - 0.5, y: 2, vx: 1, vy: 0 });
    const state = tick({ ...start, scores: { left: WIN_SCORE - 1, right: 3 } });
    expect(state.scores.left).toBe(WIN_SCORE);
    expect(state.winner).toBe("left");
    expect(tick(state)).toBe(state);
    expect(movePaddle(state, "left", 1)).toBe(state);
  });
});

describe("aiMove", () => {
  it("follows a ball in its half at limited speed", () => {
    const state = aiMove(withBall({ x: 60, y: 1, vx: 1, vy: 0 }), "right");
    expect(state.paddles.right).toBe(MIDDLE - AI_SPEED);
  });

  it("waits in the middle until the ball reaches its half", () => {
    const state = aiMove(withBall({ x: 10, y: 1, vx: 1, vy: 0 }), "right");
    expect(state.paddles.right).toBe(MIDDLE);
  });

  it("returns to the middle while the ball moves away", () => {
    const start = withBall({ x: 60, y: 1, vx: -1, vy: 0 }, { left: MIDDLE, right: 0 });
    expect(aiMove(start, "right").paddles.right).toBe(AI_SPEED);
  });

  it("can be beaten by angling the ball off the paddle's edge", () => {
    const random = seeded(1);
    let state = newGame(random);
    for (let i = 0; i < 100_000 && !state.winner; i++) {
      // The player lines up so the ball meets the top of the paddle.
      if (state.ball.vx < 0)
        state = centerPaddleAt(state, "left", state.ball.y + PADDLE_HEIGHT / 2);
      state = tick(aiMove(state, "right"), random);
      expect(state.ball.y).toBeGreaterThanOrEqual(0);
      expect(state.ball.y).toBeLessThanOrEqual(HEIGHT);
    }
    expect(state.winner).toBe("left");
  });
});

describe("step", () => {
  it("moves the players' paddles and lets the computer play the right", () => {
    const start = withBall({ x: 60, y: 1, vx: 1, vy: 0 });
    const one = step(start, { left: 1, right: 1 }, false, half);
    expect(one.paddles).toEqual({ left: MIDDLE + PADDLE_SPEED, right: MIDDLE - AI_SPEED });
    const two = step(start, { left: -1, right: 1 }, true, half);
    expect(two.paddles).toEqual({ left: MIDDLE - PADDLE_SPEED, right: MIDDLE + PADDLE_SPEED });
    expect(two.ball.x).toBe(61);
  });
});

describe("inputFromKeys", () => {
  it("maps W/S and the arrows to the left paddle with one player", () => {
    expect(inputFromKeys(new Set(["KeyW"]), false)).toEqual({ left: -1, right: 0 });
    expect(inputFromKeys(new Set(["ArrowDown"]), false)).toEqual({ left: 1, right: 0 });
    expect(inputFromKeys(new Set(["KeyW", "KeyS"]), false)).toEqual({ left: 0, right: 0 });
  });

  it("gives the arrows to the right paddle with two players", () => {
    expect(inputFromKeys(new Set(["KeyS", "ArrowUp"]), true)).toEqual({ left: 1, right: -1 });
  });
});
