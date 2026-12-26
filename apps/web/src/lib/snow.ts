/**
 * Snow for the new chat page. Gusts of wind carry it one way, then the other. It settles on top of the chat box, and once there is enough it
 * slides along to the nearest side and falls past. Plain numbers here; the canvas is
 * `components/snow.tsx`.
 */

/** Something snow lands on, in the canvas's pixels. */
export interface Ledge {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface Flake {
  x: number;
  y: number;
  radius: number;
  /** Pixels a second. */
  fall: number;
  /** Where it is in its sway from side to side. */
  sway: number;
  /** Sideways speed left over from sliding off the box. */
  push: number;
  /** Which way it is sliding along the snow on the box, or 0 in the air. */
  slide: -1 | 0 | 1;
}

export interface Wind {
  /** Sideways, in pixels a second. Below 0 it blows left. */
  speed: number;
  /** The speed it is building or dying down to. */
  toward: number;
  /** Seconds until it changes. */
  left: number;
  /** Seconds it has blown for, which moves the eddies on. */
  time: number;
  /** How far it has blown, which carries stronger and weaker patches across with it. */
  blown: number;
}

export interface Snow {
  width: number;
  height: number;
  wind: Wind;
  flakes: Flake[];
  /** How deep the snow lies across the box, from its left side. */
  drift: Float32Array;
}

/** How wide each step across the drift is. */
export const STEP = 4;
/** The deepest it lies, in the middle. It thins towards the sides. */
export const DEEPEST = 9;
/** Few enough to draw in well under a millisecond, however large the window. */
export const MOST_FLAKES = 110;
/** How fast it melts, in pixels a second, so there is always room for more. */
const MELT = 0.01;
const SLIDE_SPEED = 38;
/** How many of those that land slide along even where there is room to settle. */
const SLIDERS = 0.3;

/** The strongest a gust blows, in pixels a second. */
export const STRONGEST = 110;
/** How fast the wind turns to its next gust. Low enough to swing round, not snap. */
const TURN = 0.9;
/** How fast the air swirls, even between gusts. Slower than any flake falls, so none rise. */
const EDDY = 16;
/** Wind this strong decides which way snow slides off the box. */
const SWEEPING = 25;

const between = (from: number, to: number) => from + Math.random() * (to - from);

function flake(width: number, y: number): Flake {
  const radius = between(0.8, 2.4);
  return {
    x: between(0, width),
    y,
    radius,
    // Larger ones look nearer, so they fall faster.
    fall: 18 + radius * 14 + between(0, 8),
    sway: between(0, Math.PI * 2),
    push: 0,
    slide: 0,
  };
}

/** The next gust. It mostly turns round, and is sometimes only a breeze. */
function gust(speed: number): Pick<Wind, "toward" | "left"> {
  const way = (speed < 0 ? 1 : -1) * (Math.random() < 0.7 ? 1 : -1);
  const strength = Math.random() < 0.25 ? between(0, 20) : between(35, STRONGEST);
  return { toward: way * strength, left: between(2.5, 6.5) };
}

function createWind(): Wind {
  const first = gust(between(-1, 1));
  return { ...first, speed: first.toward, time: between(0, 60), blown: 0 };
}

export function stepWind(wind: Wind, seconds: number) {
  wind.left -= seconds;
  if (wind.left <= 0) Object.assign(wind, gust(wind.speed));
  wind.speed += (wind.toward - wind.speed) * Math.min(1, TURN * seconds);
  wind.time += seconds;
  wind.blown += wind.speed * seconds;
}

/** How the air moves at a point: the gust, uneven across the page, and the eddies in it. */
function airAt({ speed, time, blown }: Wind, x: number, y: number) {
  const patch = 0.8 + 0.2 * Math.sin((x - blown) * 0.008 + y * 0.004);
  return {
    across: speed * patch + EDDY * Math.sin(y * 0.013 + x * 0.005 + time * 0.9),
    down: EDDY * Math.sin(x * 0.011 - y * 0.006 + time * 1.3),
  };
}

/** Snow that has yet to reach the page: it all starts above the top and falls in. */
export function createSnow(width: number, height: number): Snow {
  const snow = { width, height, wind: createWind(), flakes: [], drift: new Float32Array(0) };
  resizeSnow(snow, width, height);
  return snow;
}

/** Fits it to a new size. What is already falling carries on, and any more comes from above. */
export function resizeSnow(snow: Snow, width: number, height: number) {
  const { flakes } = snow;
  if (snow.width > 0) for (const it of flakes) it.x *= width / snow.width;
  snow.width = width;
  snow.height = height;
  const count = Math.min(MOST_FLAKES, Math.round((width * height) / 9000));
  flakes.length = Math.min(flakes.length, count);
  // Spread over a page's height, so it comes in steadily rather than all at once.
  while (flakes.length < count) flakes.push(flake(width, between(-height, -5)));
}

/** The top of whatever is at `x`: a narrower card may stand higher than the box in front of it. */
export function surfaceAt(ledges: Ledge[], x: number): number {
  let top = Infinity;
  for (const ledge of ledges)
    if (x >= ledge.left && x <= ledge.right && ledge.top < top) top = ledge.top;
  return top;
}

/** The whole of what snow lands on. */
export function outline(ledges: Ledge[]): Ledge | null {
  if (ledges.length === 0) return null;
  return {
    left: Math.min(...ledges.map((ledge) => ledge.left)),
    right: Math.max(...ledges.map((ledge) => ledge.right)),
    top: Math.min(...ledges.map((ledge) => ledge.top)),
    bottom: Math.max(...ledges.map((ledge) => ledge.bottom)),
  };
}

/** How deep it can lie at a step, uneven so the top is not a ruled line. */
function roomAt(index: number, steps: number) {
  const side = Math.min(index, steps - 1 - index);
  const uneven = 0.78 + 0.14 * Math.sin(index * 0.23) + 0.08 * Math.sin(index * 0.61);
  return Math.min(DEEPEST, 1 + side * 0.55) * uneven;
}

/** Adds one flake's worth of snow, spread over its neighbours. False where it is already full. */
function settle(drift: Float32Array, index: number, radius: number): boolean {
  if (drift[index]! >= roomAt(index, drift.length)) return false;
  for (let near = -2; near <= 2; near++) {
    const at = index + near;
    if (at < 0 || at >= drift.length) continue;
    const share = (3 - Math.abs(near)) / 9;
    drift[at] = Math.min(roomAt(at, drift.length), drift[at]! + radius * share * 2.2);
  }
  return true;
}

/** Moves everything on by `seconds`. */
export function stepSnow(snow: Snow, ledges: Ledge[], seconds: number) {
  const box = outline(ledges);
  const steps = box ? Math.max(1, Math.ceil((box.right - box.left) / STEP)) : 0;
  if (snow.drift.length !== steps) snow.drift = new Float32Array(steps);
  const { drift, flakes, width, height, wind } = snow;
  stepWind(wind, seconds);
  for (let i = 0; i < steps; i++) drift[i] = Math.max(0, drift[i]! - MELT * seconds);

  for (let i = 0; i < flakes.length; i++) {
    const it = flakes[i]!;
    const before = it.y;
    const beforeX = it.x;
    if (it.slide) it.x += it.slide * SLIDE_SPEED * seconds;
    else {
      it.sway += seconds * 0.9;
      it.push *= Math.max(0, 1 - seconds * 1.2);
      const air = airAt(wind, it.x, it.y);
      // Larger ones look nearer, so the wind carries them further too.
      const carried = air.across * (0.6 + it.radius * 0.25);
      it.x += (Math.sin(it.sway) * 7 + it.push + carried) * seconds;
      it.y += (it.fall + air.down) * seconds;
    }
    if (it.y - it.radius > height) {
      flakes[i] = flake(width, between(-30, -5));
      continue;
    }
    // Off one side and back in at the other.
    if (it.x < -5) it.x = width + 5;
    else if (it.x > width + 5) it.x = -5;

    if (!box || it.x < box.left || it.x > box.right) {
      // Over the side: it keeps a little of its speed, then falls past the box.
      if (it.slide) it.push = it.slide * SLIDE_SPEED * 0.6;
      it.slide = 0;
      continue;
    }
    const index = Math.min(steps - 1, Math.floor((it.x - box.left) / STEP));
    const top = surfaceAt(ledges, it.x) - drift[index]!;
    if (it.slide) {
      it.y = top - it.radius;
      // It comes to rest where there is room, but not at the first dip.
      if (Math.random() < seconds * 0.25 && settle(drift, index, it.radius))
        flakes[i] = flake(width, between(-30, -5));
      continue;
    }
    if (it.y < top || it.y > box.bottom) continue;
    if (before <= top + STEP) {
      if (Math.random() >= SLIDERS && settle(drift, index, it.radius))
        flakes[i] = flake(width, between(-30, -5));
      else {
        const way =
          Math.abs(wind.speed) > SWEEPING ? wind.speed : it.x - (box.left + box.right) / 2;
        it.slide = way < 0 ? -1 : 1;
        it.y = top - it.radius;
      }
      continue;
    }
    // It blew into the side of the box, so it bounces off, or the box grew over it.
    if (beforeX <= box.left || it.x - box.left < STEP * 2) {
      it.x = box.left - it.radius;
      it.push = -Math.abs(wind.speed);
    } else if (beforeX >= box.right || box.right - it.x < STEP * 2) {
      it.x = box.right + it.radius;
      it.push = Math.abs(wind.speed);
    } else flakes[i] = flake(width, between(-30, -5));
  }
}

/** Draws it all as one shape, in whatever colour is set. */
export function drawSnow(context: CanvasRenderingContext2D, snow: Snow, ledges: Ledge[]) {
  context.clearRect(0, 0, snow.width, snow.height);
  context.beginPath();
  for (const { x, y, radius } of snow.flakes) {
    context.moveTo(x + radius, y);
    context.arc(x, y, radius, 0, Math.PI * 2);
  }
  context.fill();

  const box = outline(ledges);
  if (!box) return;
  const { drift } = snow;
  const xAt = (index: number) => Math.min(box.right, box.left + (index + 0.5) * STEP);
  // One stretch for each height, so a narrower card above the box keeps its square corners.
  let start = 0;
  while (start < drift.length) {
    const top = surfaceAt(ledges, xAt(start));
    let end = start;
    while (end < drift.length && surfaceAt(ledges, xAt(end)) === top) end++;
    if (top !== Infinity) {
      const from = xAt(start) - STEP / 2;
      const to = Math.min(box.right, xAt(end - 1) + STEP / 2);
      context.beginPath();
      context.moveTo(from, top);
      for (let i = start; i < end; i++) context.lineTo(xAt(i), top - drift[i]!);
      context.lineTo(to, top);
      context.fill();
    }
    start = end;
  }
}
