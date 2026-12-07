/** First names that get confetti and a greeting when they sign in. */
const CELEBRATED = ["igor", "scott", "drew"];

/**
 * The first name to greet with confetti, or null for everyone else. Only the
 * first word of the display name counts, in any case: "Igor Amidzic",
 * "scott" and "DREW" qualify, "Igorevich" and "Great Scott" do not.
 */
export function celebratedName(displayName: string): string | null {
  const first = displayName.trim().split(/\s+/)[0] ?? "";
  return CELEBRATED.includes(first.toLowerCase()) ? first : null;
}

export interface ConfettiPiece {
  /** Horizontal start, in percent of the viewport width. */
  left: number;
  /** Seconds before the piece starts to fall. */
  delay: number;
  /** Seconds the fall takes. */
  duration: number;
  /** Sideways drift over the fall, in pixels. */
  drift: number;
  /** Turns over the fall. */
  spin: number;
  color: string;
}

const COLORS = ["#f43f5e", "#f59e0b", "#10b981", "#3b82f6", "#8b5cf6", "#ec4899"];

/** Pieces for one shower; `random` is injectable so tests can pin it. */
export function confettiPieces(count: number, random: () => number = Math.random): ConfettiPiece[] {
  return Array.from({ length: count }, () => ({
    left: random() * 100,
    delay: random() * 1.5,
    duration: 2.5 + random() * 2,
    drift: (random() - 0.5) * 160,
    spin: 1 + random() * 3,
    color: COLORS[Math.floor(random() * COLORS.length)] ?? COLORS[0]!,
  }));
}

/** How long a shower lasts, so the overlay can be removed after it. */
export function showerLength(pieces: ConfettiPiece[]): number {
  return Math.max(0, ...pieces.map((piece) => piece.delay + piece.duration));
}
