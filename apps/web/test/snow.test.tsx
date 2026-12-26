// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Snow } from "../src/components/snow";
import {
  createSnow,
  DEEPEST,
  MOST_FLAKES,
  MOST_GRAINS,
  resizeSnow,
  SCRAPER,
  scrapeSnow,
  stepSnow,
  STRONGEST,
  surfaceAt,
  type Flake,
  type Grain,
} from "../src/lib/snow";
import { renderPage } from "./render";

const box = { left: 100, right: 500, top: 200, bottom: 300 };

function falling(x: number, y: number): Flake {
  return { x, y, radius: 2, fall: 50, sway: 0, push: 0 };
}

function snowWith(...flakes: Flake[]) {
  return {
    width: 600,
    height: 400,
    wind: blowing(0),
    flakes,
    grains: [] as Grain[],
    drift: new Float32Array(100),
  };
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

  it.each([
    ["still air", 0],
    ["a strong wind", 80],
  ])("stays where it lands on a full box in %s, and never rolls along it", (_, speed) => {
    const snow = { ...snowWith(falling(300, box.top - DEEPEST - 2)), wind: blowing(speed) };
    const [flake] = snow.flakes;
    snow.drift.fill(DEEPEST);
    for (let i = 0; i < 10; i++) stepSnow(snow, [box], 1 / 30);
    // It has joined the pile, and its flake starts again from above.
    expect(snow.flakes[0]).not.toBe(flake);
    expect(snow.flakes[0]!.y).toBeLessThan(box.top - DEEPEST - 2);
    expect(Math.abs(flake!.x - 300)).toBeLessThan(30);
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

  it("piles up high within a few minutes", () => {
    const snow = createSnow(1200, 800);
    const wide = { left: 216, right: 984, top: 400, bottom: 520 };
    for (let i = 0; i < 30 * 60 * 4; i++) stepSnow(snow, [wide], 1 / 30);
    expect(Math.max(...snow.drift)).toBeGreaterThan(18);
  });

  it("keeps the pile while the box is away, and fits it to a new width", () => {
    const snow = snowWith();
    snow.drift.fill(10, 50);
    stepSnow(snow, [], 0.1);
    expect(snow.drift[75]).toBe(10);
    stepSnow(snow, [{ ...box, right: 300 }], 0.1);
    expect(snow.drift).toHaveLength(50);
    expect(snow.drift[10]).toBe(0);
    expect(snow.drift[35]).toBeCloseTo(10, 1);
  });

  it("is scraped off where the pointer goes, without gaps, and flies off", () => {
    const snow = snowWith();
    snow.drift.fill(20);
    // One quick sweep along the top of the box, from x 200 to 400.
    scrapeSnow(snow, [box], { x: 200, y: 195 }, { x: 400, y: 195 }, 1 / 30);
    expect([...snow.drift.slice(25, 75)].every((depth) => depth === 0)).toBe(true);
    expect(snow.drift[20]).toBe(20);
    expect(snow.drift[80]).toBe(20);
    expect(snow.grains.length).toBeGreaterThan(0);
    expect(snow.grains.length).toBeLessThanOrEqual(MOST_GRAINS);
    const across = snow.grains.reduce((sum, grain) => sum + grain.across, 0);
    expect(across).toBeGreaterThan(0);
    for (let i = 0; i < 30 * 5; i++) stepSnow(snow, [box], 1 / 30);
    expect(snow.grains).toHaveLength(0);
  });

  it("is only skimmed by a pointer passing over the top", () => {
    const snow = snowWith();
    snow.drift.fill(20);
    const y = box.top - 15 - SCRAPER;
    scrapeSnow(snow, [box], { x: 200, y }, { x: 400, y }, 1 / 30);
    expect(snow.drift[50]).toBeGreaterThanOrEqual(15);
    expect(snow.drift[50]).toBeLessThan(16);
  });

  it.each([
    ["above the snow", 150],
    ["inside the box", 250],
  ])("stays put when the pointer moves %s", (_, y) => {
    const snow = snowWith();
    snow.drift.fill(20);
    scrapeSnow(snow, [box], { x: 200, y }, { x: 400, y }, 1 / 30);
    expect([...snow.drift].every((depth) => depth === 20)).toBe(true);
    expect(snow.grains).toHaveLength(0);
  });
});

describe("snow on the page", () => {
  /** Where each flake is drawn in the latest frame, as "x,y". */
  let drawn: string[] = [];
  let frames: FrameRequestCallback[] = [];
  let now = 0;

  function runFrames(count: number) {
    for (let i = 0; i < count; i++) {
      now += 40;
      const due = frames;
      frames = [];
      for (const frame of due) frame(now);
    }
  }

  beforeEach(() => {
    frames = [];
    now = performance.now();
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    vi.stubGlobal("cancelAnimationFrame", () => (frames = []));
    vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(600);
    vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(400);
    const context = {
      setTransform: vi.fn(),
      clearRect: () => (drawn = []),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      arc: (x: number, y: number) => drawn.push(`${x.toFixed(3)},${y.toFixed(3)}`),
      fill: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as RenderingContext,
    );
  });

  it("carries on where it left off when the page is opened again", () => {
    const first = renderPage(<Snow />);
    runFrames(100);
    const left = drawn;
    expect(left.length).toBeGreaterThan(0);
    first.unmount();

    const { container } = renderPage(<Snow />);
    // The new canvas is set up for the snow it is given.
    expect(container.querySelector("canvas")!.width).toBe(600);
    runFrames(1);
    expect(drawn).toHaveLength(left.length);
    const near = drawn.filter((at, i) => {
      const [x, y] = at.split(",").map(Number);
      const [wasX, wasY] = left[i]!.split(",").map(Number);
      return Math.abs(x! - wasX!) < 20 && Math.abs(y! - wasY!) < 20;
    });
    // One may reach the edge and start again.
    expect(near.length).toBeGreaterThan(left.length - 4);
  });

  it("starts afresh after it is turned off and on", async () => {
    renderPage(<Snow />);
    runFrames(200);
    expect(drawn.some((at) => Number(at.split(",")[1]) > 0)).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Snow", pressed: true }));
    await userEvent.click(screen.getByRole("button", { name: "Snow", pressed: false }));
    runFrames(1);
    expect(drawn.every((at) => Number(at.split(",")[1]) < 5)).toBe(true);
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
