import { describe, expect, it } from "vitest";
import {
  AI_SPEED,
  aiMove,
  type GameState,
  HEIGHT,
  LEFT_PADDLE_X,
  MAX_SPEED_X,
  MAX_SPEED_Y,
  movePaddle,
  newGame,
  PADDLE_HEIGHT,
  RIGHT_PADDLE_X,
  SERVE_SPEED_X,
  tick,
  WIDTH,
  WIN_SCORE,
} from "../src/game";

const half = () => 0.5;

function withBall(ball: GameState["ball"], paddles = { left: 8, right: 8 }): GameState {
  return { ...newGame(half), ball, paddles };
}

describe("newGame", () => {
  it("starts with the ball in the middle and no score", () => {
    const state = newGame(half);
    expect(state.ball.x).toBe((WIDTH - 1) / 2);
    expect(state.ball.y).toBe((HEIGHT - 1) / 2);
    expect(Math.abs(state.ball.vx)).toBe(SERVE_SPEED_X);
    expect(state.scores).toEqual({ left: 0, right: 0 });
    expect(state.winner).toBeNull();
  });
});

describe("movePaddle", () => {
  it("keeps the paddle on the field", () => {
    let state = newGame(half);
    for (let i = 0; i < HEIGHT * 2; i++) state = movePaddle(state, "left", -1);
    expect(state.paddles.left).toBe(0);
    for (let i = 0; i < HEIGHT * 2; i++) state = movePaddle(state, "left", 1);
    expect(state.paddles.left).toBe(HEIGHT - PADDLE_HEIGHT);
  });
});

describe("tick", () => {
  it("moves the ball by its velocity", () => {
    const state = tick(withBall({ x: 20, y: 10, vx: 0.5, vy: 0.25 }));
    expect(state.ball).toEqual({ x: 20.5, y: 10.25, vx: 0.5, vy: 0.25 });
  });

  it("bounces off the top and bottom walls", () => {
    expect(tick(withBall({ x: 20, y: 0.2, vx: 0.5, vy: -0.5 })).ball.vy).toBe(0.5);
    const bottom = tick(withBall({ x: 20, y: HEIGHT - 1.2, vx: 0.5, vy: 0.5 })).ball;
    expect(bottom.vy).toBe(-0.5);
    expect(bottom.y).toBeCloseTo(HEIGHT - 1.3);
  });

  it("bounces off a paddle and speeds up", () => {
    const ball = { x: LEFT_PADDLE_X + 1.5, y: 9.5, vx: -1, vy: 0 };
    const state = tick(withBall(ball, { left: 8, right: 8 }));
    expect(state.ball.vx).toBeGreaterThan(1);
    expect(state.ball.x).toBeGreaterThanOrEqual(LEFT_PADDLE_X + 1);
    expect(state.scores).toEqual({ left: 0, right: 0 });
  });

  it("sends edge hits off at a steep angle", () => {
    const ball = { x: RIGHT_PADDLE_X - 1.5, y: 8, vx: 1, vy: 0 };
    const state = tick(withBall(ball, { left: 8, right: 8 }));
    expect(state.ball.vx).toBeLessThan(0);
    expect(state.ball.vy).toBeLessThan(0);
    expect(Math.abs(state.ball.vy)).toBeLessThanOrEqual(MAX_SPEED_Y);
  });

  it("caps the horizontal speed", () => {
    const ball = { x: LEFT_PADDLE_X + 2, y: 9.5, vx: -MAX_SPEED_X, vy: 0 };
    expect(tick(withBall(ball)).ball.vx).toBe(MAX_SPEED_X);
  });

  it("lets the ball past a paddle that is out of the way", () => {
    let state = withBall({ x: LEFT_PADDLE_X + 1.5, y: 2, vx: -1, vy: 0 }, { left: 12, right: 8 });
    state = tick(state);
    expect(state.ball.vx).toBe(-1);
    state = tick(tick(state));
    expect(state.scores).toEqual({ left: 0, right: 1 });
    // The player who conceded is served to.
    expect(state.ball.vx).toBeLessThan(0);
    expect(state.ball.x).toBe((WIDTH - 1) / 2);
  });

  it("ends the game at the winning score", () => {
    const start = withBall({ x: WIDTH - 1.5, y: 2, vx: 1, vy: 0 }, { left: 8, right: 12 });
    const state = tick({ ...start, scores: { left: WIN_SCORE - 1, right: 3 } });
    expect(state.scores.left).toBe(WIN_SCORE);
    expect(state.winner).toBe("left");
    expect(tick(state)).toBe(state);
    expect(movePaddle(state, "left", 1)).toBe(state);
  });
});

describe("aiMove", () => {
  it("follows an approaching ball at limited speed", () => {
    const state = aiMove(withBall({ x: 40, y: 1, vx: 1, vy: 0 }), "right");
    expect(state.paddles.right).toBe(8 - AI_SPEED);
  });

  it("waits in the middle until the ball reaches its half", () => {
    const middle = (HEIGHT - PADDLE_HEIGHT) / 2;
    const start = withBall({ x: 10, y: 1, vx: 1, vy: 0 }, { left: middle, right: middle });
    expect(aiMove(start, "right").paddles.right).toBe(middle);
  });

  it("returns to the middle while the ball moves away", () => {
    const state = aiMove(withBall({ x: 40, y: 1, vx: -1, vy: 0 }, { left: 8, right: 0 }), "right");
    expect(state.paddles.right).toBe(AI_SPEED);
  });

  it("can be beaten by angling the ball off the paddle's edge", () => {
    // Small deterministic generator so the rally plays out the same way every run.
    let seed = 1;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    let state = newGame(random);
    for (let i = 0; i < 100_000 && !state.winner; i++) {
      // The player lines up so the ball meets the top of the paddle.
      if (state.ball.vx < 0)
        state = movePaddle(state, "left", state.ball.y + 0.3 - state.paddles.left);
      state = tick(aiMove(state, "right"), random);
      expect(state.ball.y).toBeGreaterThanOrEqual(0);
      expect(state.ball.y).toBeLessThanOrEqual(HEIGHT - 1);
    }
    expect(state.winner).toBe("left");
  });
});
