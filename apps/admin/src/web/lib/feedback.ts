/** Shares of findings and whether two of them differ, and the emojis that people gave. */

import type { FeedbackPeriod, FeedbackUnit, Tally } from "@af/admin-api";

/** So many of these. */
export interface Part {
  count: number;
  of: number;
}

/** What a tally says about how auto review is taken. */
export const MEASURES = {
  fixed: {
    label: "Fixed",
    text: "Findings whose problem is gone from the merged code.",
    better: "up",
    part: ({ fixed, findings }: Tally): Part => ({ count: fixed, of: findings }),
  },
  rejected: {
    label: "Turned down",
    text: "Findings that people called wrong, intended or not worth it, or that a later review took back.",
    better: "down",
    part: ({ rejected, findings }: Tally): Part => ({ count: rejected, of: findings }),
  },
  silent: {
    label: "No answer",
    text: "Findings that were merged as they were, without a word or a thumb.",
    better: "down",
    part: ({ resolved, ignored, findings }: Tally): Part => ({
      count: resolved + ignored,
      of: findings,
    }),
  },
  liked: {
    label: "Thumbs up",
    text: "Findings with more thumbs up than down, of those where one of the two leads.",
    better: "up",
    part: ({ liked, disliked }: Tally): Part => ({ count: liked, of: liked + disliked }),
  },
} as const satisfies Record<
  string,
  { label: string; text: string; better: "up" | "down"; part: (tally: Tally) => Part }
>;
export type Measure = keyof typeof MEASURES;

/** So sure is a range: it holds the true share 19 times out of 20. */
const SURE = 1.96;

/**
 * A share in percent, with the range in which it could lie. A few findings say little, which the range
 * shows (Wilson's interval, which also holds for shares close to nothing or all).
 */
export function likely({ count, of }: Part): { value: number; low: number; high: number } | null {
  if (!of) return null;
  const share = count / of;
  const less = 1 + SURE ** 2 / of;
  const middle = (share + SURE ** 2 / (2 * of)) / less;
  const reach = (SURE * Math.sqrt((share * (1 - share)) / of + SURE ** 2 / (4 * of ** 2))) / less;
  return {
    value: share * 100,
    low: Math.max(0, middle - reach) * 100,
    high: Math.min(1, middle + reach) * 100,
  };
}

/** By how many points a share changed, and whether that is more than chance. Null: nothing to compare. */
export function changeOf(now: Part, before: Part): { points: number; clear: boolean } | null {
  const [one, other] = [likely(now), likely(before)];
  if (!one || !other) return null;
  const change = one.value - other.value;
  // Newcombe's interval of the difference between two shares.
  const [toward, away] =
    change >= 0
      ? [one.value - one.low, other.high - other.value]
      : [one.high - one.value, other.value - other.low];
  return { points: Math.round(change), clear: Math.abs(change) > Math.hypot(toward, away) };
}

/** By their names on both code hosts. GitHub has only the first few. */
const GLYPHS: Record<string, string> = {
  thumbsup: "👍",
  thumbsdown: "👎",
  heart: "❤️",
  tada: "🎉",
  rocket: "🚀",
  eyes: "👀",
  laugh: "😄",
  confused: "😕",
  clap: "👏",
  fire: "🔥",
  100: "💯",
  ok_hand: "👌",
  pray: "🙏",
  raised_hands: "🙌",
  muscle: "💪",
  star: "⭐",
  sparkles: "✨",
  trophy: "🏆",
  white_check_mark: "✅",
  heavy_check_mark: "✔️",
  ballot_box_with_check: "☑️",
  x: "❌",
  no_entry: "⛔",
  no_entry_sign: "🚫",
  poop: "💩",
  thinking: "🤔",
  face_with_raised_eyebrow: "🤨",
  facepalm: "🤦",
  shrug: "🤷",
  rolling_eyes: "🙄",
  smile: "😄",
  smiley: "😃",
  grinning: "😀",
  joy: "😂",
  sweat_smile: "😅",
  slight_smile: "🙂",
  slight_frown: "🙁",
  heart_eyes: "😍",
  star_struck: "🤩",
  sunglasses: "😎",
  wink: "😉",
  cry: "😢",
  sob: "😭",
  rage: "😡",
  angry: "😠",
  robot: "🤖",
  bug: "🐛",
  bulb: "💡",
  warning: "⚠️",
  question: "❓",
  wave: "👋",
};
/** An emoji, or its name where it is not known here. */
export const glyphOf = (name: string) => GLYPHS[name] ?? `:${name}:`;
export const spokenOf = (name: string) =>
  ({ thumbsup: "thumbs up", thumbsdown: "thumbs down" })[name] ?? name.replaceAll("_", " ");

/** The most given first. */
export const mostGiven = (reactions: Record<string, number>) =>
  Object.entries(reactions)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

export const addUp = (tallies: Tally[]): Tally => {
  const sum = (of: (tally: Tally) => number) => tallies.reduce((sum, one) => sum + of(one), 0);
  return {
    findings: sum(({ findings }) => findings),
    requests: sum(({ requests }) => requests),
    fixed: sum(({ fixed }) => fixed),
    agreed: sum(({ agreed }) => agreed),
    resolved: sum(({ resolved }) => resolved),
    ignored: sum(({ ignored }) => ignored),
    rejected: sum(({ rejected }) => rejected),
    liked: sum(({ liked }) => liked),
    disliked: sum(({ disliked }) => disliked),
    reacted: sum(({ reacted }) => reacted),
    answered: sum(({ answered }) => answered),
  };
};

/** So many findings make a share that does not jump up and down by chance alone. */
const ENOUGH = 15;

export interface Step extends Tally {
  /** Its first and its last day, or the Mondays of its first and its last week. */
  from: string;
  to: string;
}

/** How many days or weeks can be taken together. */
const SIZES: Record<FeedbackUnit, number[]> = { day: [1, 2, 4, 7], week: [1, 2, 4] };

/**
 * The days or weeks one by one, or a few of them together where one has too few findings. The last
 * step is always whole, and at least three are left to see a trend.
 */
export function inSteps(
  periods: FeedbackPeriod[],
  unit: FeedbackUnit,
): { size: number; steps: Step[] } {
  const all = addUp(periods).findings;
  const sizes = SIZES[unit].filter((size) => size === 1 || periods.length / size >= 3);
  const size = sizes.find((size) => (all * size) / periods.length >= ENOUGH) ?? sizes.at(-1)!;
  const steps: Step[] = [];
  for (let end = periods.length; end > 0; end -= size) {
    const some = periods.slice(Math.max(0, end - size), end);
    steps.unshift({ ...addUp(some), from: some[0]!.start, to: some.at(-1)!.start });
  }
  return { size, steps };
}
