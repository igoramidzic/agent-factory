// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Snow } from "../src/components/snow";
import {
  createSnow,
  DEEPEST,
  MOST_FLAKES,
  resizeSnow,
  stepSnow,
  STRONGEST,
  surfaceAt,
  type Flake,
} from "../src/lib/snow";
import { renderPage } from "./render";

const box = { left: 100, right: 500, top: 200, bottom: 300 };

function falling(x: number, y: number): Flake {
  return { x, y, radius: 2, fall: 50, sway: 0, push: 0, slide: 0 };
}

function snowWith(...flakes: Flake[]) {
  return { width: 600, height: 400, wind: blowing(0), flakes, drift: new Float32Array(100) };
}

/** Wind that stays as it is for the whole test. */
function blowing(speed: number) {
  return { speed, toward: speed, left: Infinity, time: 0, blown: 0 };
}

describe("snow", () => {
  it("starts above the page and falls in from the top", () => {
    const snow = createSnow(600, 400);
    expect(snow.flakes.length).toBeGreaterThan(0);
    expect(snow.flakes.every((flake) => flake.y + flake.radius < 0)).toBe(true);
    for (let i = 0; i < 30 * 3; i++) stepSnow(snow, [], 1 / 30);
    const seen = snow.flakes.filter((flake) => flake.y > 0);
    expect(seen.length).toBeGreaterThan(0);
    // Three seconds is not long enough for any to reach the bottom.
    expect(Math.max(...seen.map((flake) => flake.y))).toBeLessThan(300);
  });

  it("keeps falling where it is when the page is resized", () => {
    const snow = createSnow(600, 400);
    for (let i = 0; i < 30 * 5; i++) stepSnow(snow, [], 1 / 30);
    const before = snow.flakes.map((flake) => ({ flake, x: flake.x, y: flake.y }));
    resizeSnow(snow, 1200, 400);
    expect(snow.flakes.length).toBeGreaterThan(before.length);
    before.forEach(({ flake, x, y }, i) => {
      expect(snow.flakes[i]).toBe(flake);
      expect(flake).toMatchObject({ x: x * 2, y });
    });
    expect(snow.flakes.slice(before.length).every((flake) => flake.y < 0)).toBe(true);
    resizeSnow(snow, 300, 400);
    expect(snow.flakes.length).toBeLessThan(before.length);
  });

  it("settles where it lands on the box", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const snow = snowWith(falling(300, 199));
    stepSnow(snow, [box], 0.1);
    expect(snow.drift[50]).toBeGreaterThan(0);
    expect(snow.drift[10]).toBe(0);
    // Its flake starts again from above.
    expect(snow.flakes[0]!.y).toBeLessThan(0);
  });

  it("slides to the nearest side of a full box, then falls past it", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const snow = snowWith(falling(130, 190));
    const [flake] = snow.flakes;
    snow.drift.fill(DEEPEST);
    for (let i = 0; i < 5; i++) stepSnow(snow, [box], 1 / 30);
    expect(flake!.slide).toBe(-1);
    for (let i = 0; i < 120; i++) stepSnow(snow, [box], 1 / 30);
    expect(snow.flakes[0]).toBe(flake);
    expect(flake!.slide).toBe(0);
    expect(flake!.x).toBeLessThan(box.left);
    expect(flake!.y).toBeGreaterThan(box.top);
  });

  it("falls past the side of the box without going behind it", () => {
    const snow = snowWith(falling(99.9, 230));
    for (let i = 0; i < 30; i++) {
      stepSnow(snow, [box], 1 / 30);
      expect(snow.flakes[0]!.x).toBeLessThan(box.left);
    }
    expect(snow.flakes[0]!.y).toBeGreaterThan(230);
  });

  it.each([
    ["left", -80],
    ["right", 80],
  ])("blows %s with the wind, still falling", (_, speed) => {
    const snow = { ...snowWith(falling(300, 50)), wind: blowing(speed) };
    for (let i = 0; i < 30; i++) stepSnow(snow, [], 1 / 30);
    const moved = snow.flakes[0]!.x - 300;
    expect(Math.sign(moved)).toBe(Math.sign(speed));
    expect(Math.abs(moved)).toBeGreaterThan(30);
    expect(snow.flakes[0]!.y).toBeGreaterThan(70);
  });

  it("blows both ways over time, turning smoothly", () => {
    const snow = createSnow(600, 400);
    const speeds: number[] = [];
    for (let i = 0; i < 30 * 300; i++) {
      stepSnow(snow, [], 1 / 30);
      speeds.push(snow.wind.speed);
    }
    expect(Math.min(...speeds)).toBeLessThan(-30);
    expect(Math.max(...speeds)).toBeGreaterThan(30);
    expect(Math.max(...speeds.map(Math.abs))).toBeLessThanOrEqual(STRONGEST);
    const turns = speeds.slice(1).map((speed, i) => Math.abs(speed - speeds[i]!));
    expect(Math.max(...turns)).toBeLessThan(STRONGEST * 0.07);
  });

  it.each([
    ["left", 95, STRONGEST],
    ["right", 505, -STRONGEST],
  ])("does not blow in through the %s side of the box", (_, x, speed) => {
    // Steps as long as they get, so each one could carry it well inside.
    const snow = { ...snowWith(falling(x, 220)), wind: blowing(speed) };
    const [flake] = snow.flakes;
    for (let i = 0; i < 10; i++) {
      stepSnow(snow, [box], 0.1);
      expect(snow.flakes[0]).toBe(flake);
      expect(flake!.x < box.left || flake!.x > box.right).toBe(true);
    }
  });

  it("slides off the box the way a strong wind blows", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const snow = { ...snowWith(falling(130, 190)), wind: blowing(80) };
    snow.drift.fill(DEEPEST);
    for (let i = 0; i < 10; i++) stepSnow(snow, [box], 1 / 30);
    expect(snow.flakes[0]!.slide).toBe(1);
  });

  it("lands on a card that stands above the box", () => {
    const card = { left: 112, right: 488, top: 170, bottom: 200 };
    expect(surfaceAt([card, box], 300)).toBe(170);
    expect(surfaceAt([card, box], 105)).toBe(200);
    expect(surfaceAt([card, box], 50)).toBe(Infinity);
  });

  it("stays shallow and small however long it snows and however large the window", () => {
    const snow = createSnow(5000, 3000);
    expect(snow.flakes).toHaveLength(MOST_FLAKES);
    for (let i = 0; i < 5000; i++) stepSnow(snow, [box], 0.1);
    expect(snow.flakes).toHaveLength(MOST_FLAKES);
    expect(Math.max(...snow.drift)).toBeLessThanOrEqual(DEEPEST);
  });
});

describe("the snow button", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  it("turns snow off and on, and remembers it", async () => {
    const user = userEvent.setup();
    const { container, unmount } = renderPage(<Snow />);
    const button = screen.getByRole("button", { name: "Snow", pressed: true });
    expect(container.querySelector("canvas")).not.toBeNull();
    await user.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector("canvas")).toBeNull();
    unmount();

    renderPage(<Snow />);
    await user.click(screen.getByRole("button", { name: "Snow", pressed: false }));
    expect(screen.getByRole("button", { name: "Snow", pressed: true })).toBeTruthy();
  });

  it("starts off where less motion is asked for, and can still be turned on", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { container } = renderPage(<Snow />);
    expect(container.querySelector("canvas")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Snow", pressed: false }));
    expect(container.querySelector("canvas")).not.toBeNull();
  });
});
