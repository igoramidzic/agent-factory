// @vitest-environment jsdom
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Snow } from "../src/components/snow";
import {
  createSnow,
  DEEPEST,
  drawSnow,
  LARGEST_BALL,
  MOST_BALLS,
  MOST_FLAKES,
  MOST_GRAINS,
  MOST_PUFFS,
  resizeSnow,
  SCRAPER,
  scrapeSnow,
  stepSnow,
  stirAir,
  STRONGEST,
  STRONGEST_STIR,
  surfaceAt,
  type Ball,
  type Flake,
  type Grain,
  type Puff,
} from "../src/lib/snow";
import { renderPage } from "./render";

const box = { left: 100, right: 500, top: 200, bottom: 300 };

function falling(x: number, y: number): Flake {
  return { x, y, radius: 2, fall: 50, sway: 0, push: 0, drop: 0 };
}

function snowWith(...flakes: Flake[]) {
  return {
    width: 600,
    height: 400,
    wind: blowing(0),
    flakes,
    grains: [] as Grain[],
    puffs: [] as Puff[],
    balls: [] as Ball[],
    drift: new Float32Array(100),
    fresh: new Float32Array(100),
    box: null,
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
    // Its flake starts again from above.
    expect(snow.flakes[0]!.y).toBeLessThan(0);
    // It sinks in little by little, deepest where it landed and a little everywhere.
    expect(snow.drift[50]).toBe(0);
    let before = 0;
    for (let i = 0; i < 20; i++) {
      stepSnow(snow, [box], 1 / 30);
      expect(snow.drift[50]! - before).toBeGreaterThan(0);
      expect(snow.drift[50]! - before).toBeLessThan(0.05);
      before = snow.drift[50]!;
    }
    expect(snow.drift[10]).toBeGreaterThan(0);
    expect(snow.drift[10]).toBeLessThan(snow.drift[50]!);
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
    expect(Math.min(...speeds)).toBeLessThan(-4);
    expect(Math.max(...speeds)).toBeGreaterThan(4);
    expect(Math.max(...speeds.map(Math.abs))).toBeLessThanOrEqual(STRONGEST);
    const turns = speeds.slice(1).map((speed, i) => Math.abs(speed - speeds[i]!));
    expect(Math.max(...turns)).toBeLessThan(STRONGEST * 0.07);
  });

  it.each([
    ["left", 95, 110],
    ["right", 505, -110],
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

  it("falls more than it drifts while the air is left alone", () => {
    const snow = createSnow(600, 4000);
    // Far enough from the sides that none goes off one and comes back in at the other.
    for (const flake of snow.flakes) flake.x = 300;
    const before = snow.flakes.map(({ y }) => y);
    for (let i = 0; i < 30 * 8; i++) stepSnow(snow, [], 1 / 30);
    snow.flakes.forEach(({ x, y }, i) =>
      expect(y - before[i]!).toBeGreaterThan(1.5 * Math.abs(x - 300)),
    );
  });

  it.each([
    ["left", { x: 200, y: 200 }, "x", -1],
    ["right", { x: 400, y: 200 }, "x", 1],
    ["up", { x: 300, y: 100 }, "y", -1],
  ] as const)("is blown %s by the pointer, then falls again", (_, to, axis, way) => {
    const flake = falling(300, 200);
    const snow = { ...snowWith(flake), height: 2000 };
    stirAir(snow, { x: 600 - to.x, y: 400 - to.y }, to, 0.15);
    for (let i = 0; i < 15; i++) stepSnow(snow, [], 1 / 30);
    expect((flake[axis] - { x: 300, y: 200 }[axis]) * way).toBeGreaterThan(20);
    for (let i = 0; i < 30 * 6; i++) stepSnow(snow, [], 1 / 30);
    expect(snow.puffs).toHaveLength(0);
    expect(Math.abs(flake.push)).toBeLessThan(3);
    expect(Math.abs(flake.drop)).toBeLessThan(3);
  });

  it("curls back beside the pointer, and is left alone far from it", () => {
    const beside = falling(300, 300);
    const far = falling(300, 900);
    const snow = { ...snowWith(beside, far), height: 2000 };
    stirAir(snow, { x: 250, y: 200 }, { x: 350, y: 200 }, 0.1);
    stepSnow(snow, [], 1 / 30);
    expect(beside.push).toBeLessThan(0);
    expect(far.push).toBe(0);
  });

  it("is not stirred by a pointer at rest", () => {
    const snow = snowWith();
    stirAir(snow, { x: 300, y: 200 }, { x: 300, y: 200 }, 0.1);
    expect(snow.puffs).toHaveLength(0);
  });

  it("stays within limits however wildly the pointer moves", () => {
    const flake = falling(300, 200);
    const snow = snowWith(flake);
    for (let i = 0; i < 200; i++) {
      stirAir(snow, { x: 0, y: 200 }, { x: 600, y: 200 }, 1 / 30);
      stepSnow(snow, [], 1 / 30);
      expect(Math.hypot(flake.push, flake.drop)).toBeLessThanOrEqual(STRONGEST_STIR);
    }
    expect(snow.puffs.length).toBeLessThanOrEqual(MOST_PUFFS);
  });

  it("is not blown up into the box from below", () => {
    const flake = falling(300, box.bottom + 5);
    const snow = snowWith(flake);
    stirAir(snow, { x: 300, y: 390 }, { x: 300, y: 310 }, 1 / 30);
    for (let i = 0; i < 20; i++) {
      stepSnow(snow, [box], 1 / 30);
      expect(snow.flakes[0]).toBe(flake);
      expect(flake.y).toBeGreaterThan(box.bottom);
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

  it("piles up high within a minute and a half, without spikes", () => {
    const snow = createSnow(1200, 800);
    const wide = { left: 216, right: 984, top: 400, bottom: 520 };
    for (let i = 0; i < 30 * 20; i++) stepSnow(snow, [wide], 1 / 30);
    expect(Math.max(...snow.drift)).toBeGreaterThan(1);
    // Away from the ends, where it slopes down.
    for (let i = 30; i < snow.drift.length - 30; i++)
      expect(Math.abs(snow.drift[i]! - snow.drift[i - 1]!)).toBeLessThan(0.6);
    for (let i = 0; i < 30 * 70; i++) stepSnow(snow, [wide], 1 / 30);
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
    // The ball it rolled up goes on a little past the pointer.
    expect(snow.drift[95]).toBe(20);
    expect(snow.balls).toHaveLength(1);
    expect(snow.grains.length).toBeGreaterThan(0);
    expect(snow.grains.length).toBeLessThanOrEqual(MOST_GRAINS);
    const across = snow.grains.reduce((sum, grain) => sum + grain.across, 0);
    expect(across).toBeGreaterThan(0);
    for (let i = 0; i < 30 * 5; i++) stepSnow(snow, [box], 1 / 30);
    expect(snow.grains).toHaveLength(0);
  });

  /** Moves the pointer along the top of the box, a little every frame. */
  function sweep(snow: ReturnType<typeof snowWith>, from: number, to: number) {
    const by = Math.sign(to - from) * 10;
    for (let x = from; x !== to; x += by) {
      scrapeSnow(snow, [box], { x, y: 190 }, { x: x + by, y: 190 }, 1 / 30);
      stepSnow(snow, [box], 1 / 30);
    }
  }

  it("rolls into a ball that grows as it is pushed sideways", () => {
    const snow = snowWith();
    snow.drift.fill(10);
    sweep(snow, 150, 200);
    expect(snow.balls).toHaveLength(1);
    const [ball] = snow.balls;
    const { radius, turn } = ball!;
    sweep(snow, 200, 350);
    expect(snow.balls).toEqual([ball]);
    expect(ball!.radius).toBeGreaterThan(radius);
    expect(ball!.radius).toBeLessThanOrEqual(LARGEST_BALL);
    expect(ball!.turn).toBeGreaterThan(turn);
    expect(ball!.x).toBeGreaterThan(350);
    // It lies on the box, and left nothing behind it.
    expect(ball!.y + ball!.radius).toBeCloseTo(box.top, 1);
    expect(Math.max(...snow.drift.slice(15, 60))).toBeLessThan(0.1);
  });

  it.each([
    ["right", 300, 490],
    ["left", 300, 110],
  ])("drops off the %s end of the box", (_, from, to) => {
    const snow = snowWith();
    snow.drift.fill(10);
    sweep(snow, from, to);
    expect(snow.balls).toHaveLength(1);
    let lowest = 0;
    for (let i = 0; i < 30 * 4; i++) {
      stepSnow(snow, [box], 1 / 30);
      for (const ball of snow.balls) {
        lowest = Math.max(lowest, ball.y);
        // Down past the end, never through the box.
        if (ball.y > box.top) expect(ball.x < box.left || ball.x > box.right).toBe(true);
      }
    }
    expect(lowest).toBeGreaterThan(box.bottom);
    expect(snow.balls).toHaveLength(0);
  });

  it("makes several balls, which push each other along", () => {
    const snow = snowWith();
    snow.drift.fill(10);
    sweep(snow, 300, 350);
    sweep(snow, 150, 200);
    expect(snow.balls).toHaveLength(2);
    const [front, back] = snow.balls;
    const { x } = front!;
    sweep(snow, 200, 380);
    expect(front!.x).toBeGreaterThan(x + 20);
    expect(back!.x).toBeLessThan(front!.x);
    const gap = Math.hypot(front!.x - back!.x, front!.y - back!.y);
    expect(gap).toBeGreaterThan(front!.radius + back!.radius - 1);
  });

  it("leaves no trail of small balls where a flick skims the top", () => {
    const snow = snowWith();
    snow.drift.fill(20, 0, 50);
    scrapeSnow(snow, [box], { x: 450, y: 194 }, { x: 100, y: 164 }, 1 / 30);
    expect(snow.drift[45]).toBeLessThan(20);
    expect(snow.balls.length).toBeLessThanOrEqual(1);
  });

  it("draws balls lumpy, and lets their lumps turn with them", () => {
    const outline = (turn: number) => {
      const points: { x: number; y: number }[] = [];
      const note = (x: number, y: number) => points.push({ x, y });
      const nothing = () => {};
      const context = { clearRect: nothing, beginPath: nothing, closePath: nothing, fill: nothing };
      const ball = {
        x: 300,
        y: 100,
        radius: 20,
        across: 0,
        down: 0,
        turn,
        resting: true,
        shape: 0.3,
      };
      drawSnow(
        { ...context, arc: nothing, moveTo: nothing, lineTo: note } as never,
        { ...snowWith(), balls: [ball] },
        [],
      );
      return points.map(({ x, y }) => Math.hypot(x - ball.x, y - ball.y));
    };
    const still = outline(0);
    expect(Math.max(...still) - Math.min(...still)).toBeGreaterThan(2);
    expect(Math.min(...still)).toBeGreaterThan(16);
    // The same lumps, however far it has rolled.
    outline(1).forEach((out, i) => expect(out).toBeCloseTo(still[i]!));
  });

  it("goes along with the box, and waits while it is away", () => {
    const snow = snowWith();
    snow.drift.fill(10);
    sweep(snow, 200, 250);
    for (let i = 0; i < 30 * 4; i++) stepSnow(snow, [box], 1 / 30);
    const [ball] = snow.balls;
    const { x, y } = ball!;
    stepSnow(snow, [], 0.1);
    expect(ball).toMatchObject({ x, y });
    const moved = { left: box.left - 50, right: box.right - 50, top: 180, bottom: 280 };
    stepSnow(snow, [moved], 1 / 30);
    expect(ball!.x).toBeCloseTo(x - 50, 1);
    expect(ball!.y).toBeCloseTo(y - 20, 1);
  });

  it("never makes more balls than it can keep up with", () => {
    const snow = snowWith();
    for (let i = 0; i < 60; i++) {
      snow.drift.fill(20);
      const x = 110 + ((i * 37) % 370);
      scrapeSnow(snow, [box], { x, y: 190 }, { x: x + 8, y: 190 }, 1 / 30);
      expect(snow.balls.length).toBeLessThanOrEqual(MOST_BALLS);
    }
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
      lineTo: vi.fn(),
      closePath: vi.fn(),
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

  it("is never blank while its size changes", () => {
    let resized = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const { container } = renderPage(<Snow />);
    runFrames(100);
    const canvas = container.querySelector("canvas")!;
    vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(500);
    // Setting a canvas's size wipes it.
    drawn = [];
    resized();
    expect(canvas.width).toBe(500);
    // Without waiting for another frame.
    expect(drawn.length).toBeGreaterThan(0);
  });

  it("keeps its pile on the box while the box slides, between its own steps", () => {
    let left = 100;
    const { container } = renderPage(
      <>
        <Snow />
        <div data-snow-ledge />
      </>,
    );
    vi.spyOn(
      container.querySelector("[data-snow-ledge]")!,
      "getBoundingClientRect",
    ).mockImplementation(() => new DOMRect(left, 200, 400, 100));
    runFrames(1);
    const soon = () => {
      drawn = [];
      now += 5;
      const due = frames;
      frames = [];
      for (const frame of due) frame(now);
      return drawn.length;
    };
    expect(soon()).toBe(0);
    left = 90;
    expect(soon()).toBeGreaterThan(0);
  });

  it("is blown along by the pointer moving over the page", () => {
    const { container } = renderPage(<Snow />);
    runFrames(300);
    const page = container.querySelector("canvas")!.parentElement!;
    const across = () => drawn.map((at) => Number(at.split(",")[0]));
    const before = across();
    // Up and down the page in rows, always moving to the right.
    for (let y = 20; y < 400; y += 60) {
      for (let x = 0; x <= 600; x += 100) {
        fireEvent.pointerMove(page, { clientX: x, clientY: y });
        runFrames(1);
      }
      fireEvent.pointerLeave(page);
    }
    const moved = across().map((x, i) => Math.abs(x - before[i]!));
    // The breeze alone takes none this far in the two seconds.
    expect(moved.filter((by) => by > 70 && by < 300).length).toBeGreaterThan(0);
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
