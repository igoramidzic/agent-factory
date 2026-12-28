/**
 * Snow for the new chat page. It falls, leaning a little with the breeze, until the pointer
 * stirs up the air and blows it about. It piles up on top of the chat box, where it lands, and
 * the pointer clears it: sideways it rolls the snow into balls, which grow, push each other along
 * and drop off the ends. Plain numbers here; the canvas is `components/snow.tsx`.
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
  /** Sideways speed from stirred air, or left over from bouncing off the side of the box. */
  push: number;
  /** Downward speed from stirred air, on top of its fall. Below 0 it is lifted. */
  drop: number;
}

/** Air the pointer has set moving. It goes along with the pointer and curls back on both sides. */
export interface Puff {
  x: number;
  y: number;
  /** Pixels a second, in its middle. */
  across: number;
  down: number;
  /** How far it reaches. It widens as it dies down. */
  size: number;
}

/** A bit of snow knocked off the pile. It flies off, falls and is gone. */
export interface Grain {
  x: number;
  y: number;
  radius: number;
  /** Pixels a second. */
  across: number;
  down: number;
}

/** Snow rolled up by the pointer. */
export interface Ball {
  x: number;
  y: number;
  radius: number;
  /** Pixels a second. */
  across: number;
  down: number;
  /** How far round it has rolled. */
  turn: number;
  /** Whether it lies on something, rather than falling. */
  resting: boolean;
  /** Where its lumps are, from 0 to 1, so no two look the same. */
  shape: number;
}

export interface Point {
  x: number;
  y: number;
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
  /** What the pointer has scraped off and is still in the air. */
  grains: Grain[];
  /** The air the pointer has stirred up, oldest first. */
  puffs: Puff[];
  balls: Ball[];
  /** How deep the snow lies across the box, from its left side. */
  drift: Float32Array;
  /** What has landed and has yet to sink into the drift, so that the pile rises without jumps. */
  fresh: Float32Array;
  /** Where the box was, so that the balls on it go along when it moves. */
  box: Ledge | null;
}

/** How wide each step across the drift is. */
export const STEP = 4;
/** The deepest it lies, in the middle. It thins towards the sides. */
export const DEEPEST = 26;
/** How many steps in from each side it takes to reach that. */
const SHOULDER = 28;
/** How far a landing flake spreads, in steps each way. Wide enough that none leaves a spike. */
const SPREAD = 14;
/** How much of it goes evenly over the whole box instead. */
const EVEN = 0.4;
/** How far the top of the pile is off, up or down, so it looks like snow and not a drawn curve. */
const ROUGH = 1.3;
/** How much more snow a flake leaves than it looks, or the pile would take all day. */
const HEAP = 14;
/** How fast landed snow sinks into the pile: most of it within two seconds. */
const SINK = 1.2;
/** Few enough to draw in well under a millisecond, however large the window. */
export const MOST_FLAKES = 110;
/** How fast it melts, in pixels a second, so there is always room for more. */
const MELT = 0.01;

/** How far around the pointer it scrapes. */
export const SCRAPER = 9;
export const MOST_GRAINS = 220;
/** How much scraped snow, in square pixels, makes one grain. */
const GRAIN = 22;
const GRAVITY = 420;
/** The fastest the pointer throws a grain sideways. */
const THROW = 260;

export const MOST_BALLS = 12;
export const LARGEST_BALL = 32;
const SMALLEST_BALL = 3;
/** How much of the snow's area is left once it is pressed into a ball. */
const PACKED = 0.35;
/** The least loose snow, in square pixels, that starts a new ball. */
const HANDFUL = 10;
/** How much of what is rolled up crumbles off as grains. */
const CRUMBS = 0.12;
/** How fast a rolling ball slows down. */
const DRAG = 2.2;

/** How many corners a ball's lumpy outline is drawn with. */
const CORNERS = 40;
/** The dents in a ball: at what angle, how far out and how large, as parts of its radius. */
const DENTS = [
  [0, 0.55, 0.13],
  [2.3, 0.42, 0.09],
  [4, 0.66, 0.1],
] as const;

/** The strongest the breeze blows, in pixels a second. Weak enough that snow mostly falls. */
export const STRONGEST = 14;
/** How fast the wind turns to its next gust. Low enough to swing round, not snap. */
const TURN = 0.9;
/** How fast the air swirls, even between gusts. Slower than any flake falls, so none rise. */
const EDDY = 10;

export const MOST_PUFFS = 100;
/** How far apart the pointer leaves puffs of air. */
const PUFF_GAP = 24;
const PUFF_SIZE = 45;
/** How fast a puff widens, in pixels a second. */
const PUFF_GROWTH = 25;
/** How much of the pointer's speed each puff takes. They overlap, so together it is more. */
const STIR = 0.08;
/** The fastest pointer that still makes a difference, in pixels a second. */
const FASTEST_POINTER = 1500;
/** How fast stirred air dies down. */
const CALM = 1.1;
/** The fastest stirred air blows, however many puffs overlap. */
export const STRONGEST_STIR = 260;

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
    drop: 0,
  };
}

/** The next turn of the breeze. It mostly turns round, and sometimes all but stops. */
function gust(speed: number): Pick<Wind, "toward" | "left"> {
  const way = (speed < 0 ? 1 : -1) * (Math.random() < 0.7 ? 1 : -1);
  const strength = Math.random() < 0.25 ? between(0, 3) : between(5, STRONGEST);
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

/** Stirs up the air along the pointer's way from one point to another. */
export function stirAir(snow: Snow, from: Point, to: Point, seconds: number) {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  if (distance === 0) return;
  const speed = Math.min(FASTEST_POINTER, distance / Math.max(seconds, 1 / 120));
  const hops = Math.ceil(distance / PUFF_GAP);
  // Shorter hops leave weaker puffs, so the same way stirs as much however many frames it takes.
  const strength = (speed * STIR * (distance / hops)) / PUFF_GAP;
  for (let hop = 1; hop <= hops; hop++)
    snow.puffs.push({
      x: from.x + ((to.x - from.x) * hop) / hops,
      y: from.y + ((to.y - from.y) * hop) / hops,
      across: ((to.x - from.x) / distance) * strength,
      down: ((to.y - from.y) / distance) * strength,
      size: PUFF_SIZE,
    });
  if (snow.puffs.length > MOST_PUFFS) snow.puffs.splice(0, snow.puffs.length - MOST_PUFFS);
}

/** Carries stirred air along until it has died down. */
function stepPuffs(snow: Snow, seconds: number) {
  const kept = Math.exp(-CALM * seconds);
  snow.puffs = snow.puffs.filter((puff) => {
    puff.x += (puff.across + snow.wind.speed) * seconds;
    puff.y += puff.down * seconds;
    puff.across *= kept;
    puff.down *= kept;
    puff.size += PUFF_GROWTH * seconds;
    return Math.hypot(puff.across, puff.down) > 0.3;
  });
}

/** How stirred air moves at a point. */
function stirredAt(puffs: Puff[], x: number, y: number) {
  let across = 0;
  let down = 0;
  for (const puff of puffs) {
    const dx = (x - puff.x) / puff.size;
    const dy = (y - puff.y) / puff.size;
    const far = dx * dx + dy * dy;
    if (far > 12) continue;
    const near = Math.exp(-far / 2);
    // Air is pushed aside, not squeezed, so what goes forward in the middle comes back beside it.
    const curl = puff.across * dy - puff.down * dx;
    across += (puff.across - curl * dy) * near;
    down += (puff.down + curl * dx) * near;
  }
  const speed = Math.hypot(across, down);
  const limit = speed > STRONGEST_STIR ? STRONGEST_STIR / speed : 1;
  return { across: across * limit, down: down * limit, speed: speed * limit };
}

/** Snow that has yet to reach the page: it all starts above the top and falls in. */
export function createSnow(width: number, height: number): Snow {
  const snow = {
    width,
    height,
    wind: createWind(),
    flakes: [],
    grains: [],
    puffs: [],
    balls: [],
    drift: new Float32Array(0),
    fresh: new Float32Array(0),
    box: null,
  };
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
  const shoulder = Math.sin((Math.min(1, (side + 1) / SHOULDER) * Math.PI) / 2);
  return DEEPEST * shoulder * uneven;
}

/** The same drift across a box of another width. */
function stretch(drift: Float32Array, steps: number): Float32Array {
  if (drift.length === 0) return new Float32Array(steps);
  return Float32Array.from({ length: steps }, (_, i) => {
    const at = (i * (drift.length - 1)) / Math.max(1, steps - 1);
    const low = Math.floor(at);
    const high = Math.min(low + 1, drift.length - 1);
    const depth = drift[low]! + (drift[high]! - drift[low]!) * (at - low);
    return Math.min(roomAt(i, steps), depth);
  });
}

/** Adds one flake's worth of snow: some of it around where it lands, the rest over the whole box. */
function settle(fresh: Float32Array, index: number, radius: number) {
  const snow = radius * HEAP;
  const even = (snow * EVEN) / fresh.length;
  for (let i = 0; i < fresh.length; i++) {
    const near = Math.max(0, SPREAD + 1 - Math.abs(i - index)) / (SPREAD + 1) ** 2;
    fresh[i] = fresh[i]! + even + snow * (1 - EVEN) * near;
  }
}

/** Lets landed snow sink into the drift, as far as there is room. */
function stepDrift({ drift, fresh }: Snow, seconds: number) {
  const sunk = 1 - Math.exp(-SINK * seconds);
  for (let i = 0; i < drift.length; i++) {
    const more = fresh[i]! * sunk;
    fresh[i] = fresh[i]! - more;
    const depth = Math.min(roomAt(i, drift.length), drift[i]! + more);
    drift[i] = Math.max(0, depth - MELT * seconds);
  }
}

/** Packs more snow onto a ball, which still lies on the same spot. */
function grow(ball: Ball, area: number) {
  const radius = Math.min(LARGEST_BALL, Math.sqrt(ball.radius ** 2 + (area * PACKED) / Math.PI));
  ball.y -= radius - ball.radius;
  ball.radius = radius;
}

/** Rolls a ball sideways. It picks up the snow it rolls over. */
function roll(snow: Snow, box: Ledge, ball: Ball, x: number) {
  const from = ball.x;
  ball.x = x;
  ball.turn += (x - from) / ball.radius;
  if (!ball.resting || Math.abs(x - from) < 0.01) return;
  const { drift, fresh } = snow;
  const reach = ball.radius / 2;
  const first = Math.max(0, Math.floor((Math.min(from, x) - reach - box.left) / STEP));
  const last = Math.floor((Math.max(from, x) + reach - box.left) / STEP);
  let depth = 0;
  for (let i = first; i <= Math.min(drift.length - 1, last); i++) {
    depth += drift[i]!;
    drift[i] = fresh[i] = 0;
  }
  if (depth > 0) grow(ball, depth * STEP);
}

/** How far apart two balls' middles are, sideways, when they touch. */
function apart(one: Ball, other: Ball) {
  return Math.sqrt(Math.max(0, (one.radius + other.radius) ** 2 - (one.y - other.y) ** 2));
}

/** Moves the balls in front of a pushed one along with it, and those in front of them. */
function shove(snow: Snow, box: Ledge, ball: Ball, way: number) {
  for (const other of snow.balls) {
    if (other === ball || !other.resting) continue;
    const ahead = (other.x - ball.x) * way;
    const touching = apart(ball, other);
    if (ahead <= 0 || ahead >= touching) continue;
    roll(snow, box, other, ball.x + way * touching);
    other.across = ball.across;
    shove(snow, box, other, way);
  }
}

/** Keeps the balls where they lie on the box when it moves or changes size. */
function followBox(snow: Snow, box: Ledge) {
  const was = snow.box;
  snow.box = box;
  if (!was) return;
  const wider = (box.right - box.left) / (was.right - was.left);
  for (const ball of snow.balls)
    if (ball.resting) {
      ball.x = box.left + (ball.x - was.left) * wider;
      ball.y += box.top - was.top;
    }
}

/** Keeps balls that ran into each other apart, and passes on their speed. */
function bump(snow: Snow, box: Ledge) {
  const { balls } = snow;
  for (let i = 0; i < balls.length; i++)
    for (let j = i + 1; j < balls.length; j++) {
      const [left, right] =
        balls[i]!.x <= balls[j]!.x ? [balls[i]!, balls[j]!] : [balls[j]!, balls[i]!];
      const overlap = apart(left, right) - (right.x - left.x);
      if (overlap <= 0) continue;
      // The heavier one gives way less.
      const weight = left.radius ** 2 / (left.radius ** 2 + right.radius ** 2);
      roll(snow, box, left, left.x - overlap * (1 - weight));
      roll(snow, box, right, right.x + overlap * weight);
      const closing = left.across - right.across;
      if (closing <= 0) continue;
      left.across -= closing * (1 - weight) * 1.3;
      right.across += closing * weight * 1.3;
    }
}

/** Keeps a ball out of what it lies on. Past the end, it tips over the corner and falls. */
function support(ball: Ball, ledges: Ledge[]) {
  ball.resting = false;
  for (const ledge of ledges) {
    const x = ball.x - Math.max(ledge.left, Math.min(ledge.right, ball.x));
    const y = ball.y - Math.max(ledge.top, Math.min(ledge.bottom, ball.y));
    const distance = Math.hypot(x, y);
    // A hair's breadth still counts, or it would hop between lying and falling.
    if (distance > ball.radius + 0.01) continue;
    if (distance === 0) {
      // The box grew over it.
      ball.y = ledge.top - ball.radius;
      ball.down = 0;
      ball.resting = true;
      continue;
    }
    const across = x / distance;
    const down = y / distance;
    ball.x += across * (ball.radius - distance);
    ball.y += down * (ball.radius - distance);
    const into = Math.min(0, ball.across * across + ball.down * down);
    ball.across -= into * across;
    ball.down -= into * down;
    if (down < -0.7) ball.resting = true;
  }
}

/** Rolls the balls on, until they lie still or have dropped off the page. */
function stepBalls(snow: Snow, ledges: Ledge[], box: Ledge, seconds: number) {
  for (const ball of snow.balls) {
    if (ball.resting) {
      ball.across *= Math.exp(-DRAG * seconds);
      if (Math.abs(ball.across) < 2) ball.across = 0;
      ball.radius -= MELT * seconds;
    }
    ball.down += GRAVITY * seconds;
    roll(snow, box, ball, ball.x + ball.across * seconds);
    ball.y += ball.down * seconds;
    support(ball, ledges);
  }
  bump(snow, box);
  snow.balls = snow.balls.filter(
    (ball) => ball.y - ball.radius <= snow.height && ball.radius > SMALLEST_BALL / 2,
  );
}

/** Whether a point is on snow the pointer could clear or roll. */
export function overSnow(snow: Snow, ledges: Ledge[], { x, y }: Point) {
  if (snow.balls.some((ball) => Math.hypot(ball.x - x, ball.y - y) < ball.radius + SCRAPER))
    return true;
  const box = outline(ledges);
  if (!box) return false;
  const depth = snow.drift[Math.floor((x - box.left) / STEP)] ?? 0;
  const ground = surfaceAt(ledges, x);
  return depth > 0 && y <= ground && y > ground - depth - SCRAPER;
}

/**
 * Scrapes off the snow the pointer passes through on its way from one point to another, down to
 * the bottom of the pointer's reach. Passing over the top only skims it. Going sideways it rolls
 * what comes loose into a ball in front of it. Otherwise the snow flies off.
 */
export function scrapeSnow(snow: Snow, ledges: Ledge[], from: Point, to: Point, seconds: number) {
  const box = outline(ledges);
  if (!box) return;
  followBox(snow, box);
  const { drift, fresh, grains, balls } = snow;
  const sideways = Math.abs(to.x - from.x) > Math.abs(to.y - from.y);
  const way = to.x < from.x ? -1 : 1;
  const speed = (to.x - from.x) / Math.max(seconds, 1 / 120);
  const thrown = Math.max(-THROW, Math.min(THROW, speed * 0.4));
  // In short hops, so a quick sweep leaves no gaps.
  const hops = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / STEP));
  for (let hop = 0; hop <= hops; hop++) {
    const x = from.x + ((to.x - from.x) * hop) / hops;
    const y = from.y + ((to.y - from.y) * hop) / hops;
    const first = Math.max(0, Math.floor((x - SCRAPER - box.left) / STEP));
    const last = Math.min(drift.length - 1, Math.floor((x + SCRAPER - box.left) / STEP));
    let rolled = sideways
      ? balls.find((ball) => {
          const ahead = (ball.x - x) * way;
          return ball.resting && ahead > 0 && ahead < ball.radius + SCRAPER * 2;
        })
      : undefined;
    // Skimming the top is not enough to roll any up. It takes a pointer in the lower half.
    const deepest = Math.max(0, ...drift.subarray(first, last + 1));
    const low = y + SCRAPER > surfaceAt(ledges, x) - deepest / 2;
    const rolling = sideways && low && (!!rolled || balls.length < MOST_BALLS);
    let taken = 0;
    for (let i = first; i <= last; i++) {
      const middle = box.left + (i + 0.5) * STEP;
      const reach = Math.sqrt(Math.max(0, SCRAPER ** 2 - (middle - x) ** 2));
      const ground = surfaceAt(ledges, middle);
      const depth = drift[i]!;
      if (reach === 0 || depth === 0 || y - reach > ground || y + reach < ground - depth) continue;
      const kept = Math.min(depth, Math.max(0, ground - y - reach));
      drift[i] = kept;
      fresh[i] = 0;
      const area = (depth - kept) * STEP;
      taken += area;
      const loose = Math.floor((area * (rolling ? CRUMBS : 1)) / GRAIN + Math.random());
      for (let n = 0; n < loose && grains.length < MOST_GRAINS; n++)
        grains.push({
          x: middle,
          y: ground - between(kept, depth),
          radius: between(0.7, 1.9),
          across: thrown * between(0.4, 1.1) + between(-35, 35),
          down: -between(20, 120),
        });
    }
    if (rolling && !rolled && taken >= HANDFUL) {
      const start = Math.max(box.left, Math.min(box.right, x + way));
      rolled = {
        x: start,
        y: surfaceAt(ledges, start) - SMALLEST_BALL,
        radius: SMALLEST_BALL,
        across: 0,
        down: 0,
        turn: 0,
        resting: true,
        shape: Math.random(),
      };
      balls.push(rolled);
    }
    if (rolling && rolled) grow(rolled, taken);

    for (const ball of balls) {
      if (!ball.resting) continue;
      const touching = Math.sqrt(Math.max(0, (ball.radius + SCRAPER) ** 2 - (ball.y - y) ** 2));
      // A small ball is pushed by the snow in front of the pointer, even when that is above it, and
      // further than one hop, so the pointer never gets past it.
      const reach = Math.max(touching, rolling && taken > 0 ? STEP * 2 : 0);
      if (Math.abs(ball.x - x) >= reach) continue;
      const side = Math.sign(ball.x - x) || way;
      // A large one is moved aside over a few hops, not all at once.
      const by = Math.min(reach - Math.abs(ball.x - x), STEP * 3);
      ball.across = thrown * side > 0 ? thrown : 0;
      roll(snow, box, ball, ball.x + side * by);
      shove(snow, box, ball, side);
    }
  }
}

/** Moves scraped snow on until it lands back on the box or leaves the page. */
function stepGrains(snow: Snow, ledges: Ledge[], seconds: number) {
  snow.grains = snow.grains.filter((grain) => {
    const before = grain.y;
    grain.down += GRAVITY * seconds;
    grain.x += grain.across * seconds;
    grain.y += grain.down * seconds;
    if (grain.y - grain.radius > snow.height) return false;
    const ground = surfaceAt(ledges, grain.x);
    return !(before <= ground && grain.y > ground);
  });
}

/** Moves everything on by `seconds`. */
export function stepSnow(snow: Snow, ledges: Ledge[], seconds: number) {
  const box = outline(ledges);
  const steps = box ? Math.max(1, Math.ceil((box.right - box.left) / STEP)) : 0;
  // Kept while the box is away, for when it comes back.
  if (box && snow.drift.length !== steps) {
    snow.drift = stretch(snow.drift, steps);
    snow.fresh = stretch(snow.fresh, steps);
  }
  const { drift, fresh, flakes, width, height, wind } = snow;
  stepWind(wind, seconds);
  stepPuffs(snow, seconds);
  stepGrains(snow, ledges, seconds);
  if (box) {
    followBox(snow, box);
    stepDrift(snow, seconds);
    stepBalls(snow, ledges, box, seconds);
  }

  for (let i = 0; i < flakes.length; i++) {
    const it = flakes[i]!;
    const before = it.y;
    const beforeX = it.x;
    it.sway += seconds * 0.9;
    const stirred = stirredAt(snow.puffs, it.x, it.y);
    // Moving air catches it quickly. Once that is still, it coasts and goes back to falling.
    const caught = Math.min(1, seconds * (1.2 + 6 * Math.min(1, stirred.speed / 40)));
    it.push += (stirred.across - it.push) * caught;
    it.drop += (stirred.down - it.drop) * caught;
    const air = airAt(wind, it.x, it.y);
    // Larger ones look nearer, so the wind carries them further too.
    const carried = air.across * (0.6 + it.radius * 0.25);
    it.x += (Math.sin(it.sway) * 7 + it.push + carried) * seconds;
    it.y += (it.fall + it.drop + air.down) * seconds;
    if (it.y - it.radius > height) {
      flakes[i] = flake(width, between(-30, -5));
      continue;
    }
    // Off one side and back in at the other.
    if (it.x < -5) it.x = width + 5;
    else if (it.x > width + 5) it.x = -5;

    if (!box || it.x < box.left || it.x > box.right) continue;
    const index = Math.min(steps - 1, Math.floor((it.x - box.left) / STEP));
    const ground = surfaceAt(ledges, it.x);
    if (it.y < ground - drift[index]! || it.y > box.bottom) continue;
    // Blown up against the underside.
    if (before >= box.bottom) {
      it.y = box.bottom + it.radius;
      it.drop = 0;
      continue;
    }
    if (before <= ground + STEP) {
      settle(fresh, index, it.radius);
      flakes[i] = flake(width, between(-30, -5));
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

/** How far out a ball's edge is at an angle, as a part of its radius. */
function lump(angle: number, shape: number) {
  const from = shape * Math.PI * 2;
  return (
    1 +
    0.05 * Math.sin(angle * 2 + from) +
    0.045 * Math.sin(angle * 3 + from * 5) +
    0.03 * Math.sin(angle * 5 + from * 11) +
    0.02 * Math.sin(angle * 9 + from * 17)
  );
}

/** How far the top is off at a step. It stays the same there, and is less where little lies. */
function roughAt(index: number, depth: number) {
  const noise = Math.sin(index * 12.9898) * 43758.5453;
  return (noise - Math.floor(noise) - 0.5) * 2 * ROUGH * Math.min(1, depth / 8);
}

/** Draws it all as one shape, in whatever colour is set, so nothing shows through anything else. */
export function drawSnow(context: CanvasRenderingContext2D, snow: Snow, ledges: Ledge[]) {
  context.clearRect(0, 0, snow.width, snow.height);
  context.beginPath();
  for (const pieces of [snow.flakes, snow.grains])
    for (const { x, y, radius } of pieces) {
      context.moveTo(x + radius, y);
      context.arc(x, y, radius, 0, Math.PI * 2);
    }
  for (const { x, y, radius, turn, shape } of snow.balls) {
    for (let i = 0; i < CORNERS; i++) {
      const angle = (i / CORNERS) * Math.PI * 2;
      const out = radius * lump(angle, shape);
      const across = x + Math.cos(turn + angle) * out;
      const down = y + Math.sin(turn + angle) * out;
      if (i === 0) context.moveTo(across, down);
      else context.lineTo(across, down);
    }
    context.closePath();
    // Dents, cut out by going the other way round, so it can be seen to roll.
    for (const [angle, out, size] of DENTS) {
      const across = x + Math.cos(turn + angle) * radius * out;
      const down = y + Math.sin(turn + angle) * radius * out;
      context.moveTo(across + radius * size, down);
      context.arc(across, down, radius * size, 0, Math.PI * 2, true);
    }
  }

  const box = outline(ledges);
  const { drift } = snow;
  // One stretch for each height, so a narrower card above the box keeps its square corners.
  let start = 0;
  while (box && start < drift.length) {
    const xAt = (index: number) => Math.min(box.right, box.left + (index + 0.5) * STEP);
    const top = surfaceAt(ledges, xAt(start));
    let end = start;
    while (end < drift.length && surfaceAt(ledges, xAt(end)) === top) end++;
    if (top !== Infinity) {
      context.moveTo(xAt(start) - STEP / 2, top);
      for (let i = start; i < end; i++) {
        const depth = drift[i]!;
        context.lineTo(xAt(i), top - depth - roughAt(i, depth));
      }
      context.lineTo(Math.min(box.right, xAt(end - 1) + STEP / 2), top);
      context.closePath();
    }
    start = end;
  }
  context.fill();
}
