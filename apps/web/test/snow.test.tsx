// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Snow } from "../src/components/snow";
import { createSnow, DEEPEST, MOST_FLAKES, stepSnow, surfaceAt, type Flake } from "../src/lib/snow";
import { renderPage } from "./render";

const box = { left: 100, right: 500, top: 200, bottom: 300 };

function falling(x: number, y: number): Flake {
  return { x, y, radius: 2, fall: 50, sway: 0, push: 0, slide: 0 };
}

function snowWith(...flakes: Flake[]) {
  return { width: 600, height: 400, flakes, drift: new Float32Array(100) };
}

describe("snow", () => {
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
