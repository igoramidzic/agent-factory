import { describe, expect, it } from "vitest";
import { HEIGHT, LEFT_PADDLE_X, newGame, WIDTH } from "../src/game";
import { BALL_CHAR, PADDLE_CHAR, render } from "../src/render";

const options = { names: { left: "You", right: "Computer" }, paused: false, help: "keys" };

describe("render", () => {
  it("draws the field, paddles, ball and scores", () => {
    const state = {
      ...newGame(() => 0.5),
      ball: { x: 10, y: 3, vx: 1, vy: 0 },
      paddles: { left: 0, right: 5 },
      scores: { left: 2, right: 4 },
    };
    const lines = render(state, options);
    expect(lines).toHaveLength(HEIGHT + 5);
    for (const line of lines) expect(line).toHaveLength(WIDTH + 2);
    expect(lines[0]).toContain("You");
    expect(lines[1]).toMatch(/^\s+2\s+4\s+$/);
    // Field rows start after the names, scores and top border; column 0 is the border.
    expect(lines[3 + 3]?.[1 + 10]).toBe(BALL_CHAR);
    expect(lines[3]?.[1 + LEFT_PADDLE_X]).toBe(PADDLE_CHAR);
    expect(lines[3 + 4]?.[1 + LEFT_PADDLE_X]).toBe(" ");
    expect(lines.at(-1)).toContain("keys");
  });

  it("announces the winner and pauses", () => {
    const state = newGame(() => 0.5);
    expect(render({ ...state, winner: "right" }, options).at(-1)).toContain("Computer wins!");
    expect(render(state, { ...options, paused: true }).at(-1)).toContain("Paused");
  });
});
