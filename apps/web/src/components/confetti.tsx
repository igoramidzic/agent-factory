import { useEffect, useState, type CSSProperties } from "react";
import { confettiPieces, showerLength } from "@/lib/welcome";

/**
 * A one-off shower of confetti over the whole page. It ignores the pointer, is
 * skipped for people who ask for reduced motion, and calls `onDone` once the
 * last piece has fallen.
 */
export function Confetti({ count = 120, onDone }: { count?: number; onDone?: () => void }) {
  const [pieces] = useState(() => confettiPieces(count));

  useEffect(() => {
    if (!onDone) return;
    const timer = setTimeout(onDone, showerLength(pieces) * 1000);
    return () => clearTimeout(timer);
  }, [pieces, onDone]);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[100] overflow-hidden motion-reduce:hidden"
    >
      {pieces.map((piece, index) => (
        <span
          key={index}
          className="absolute -top-4 block h-3 w-2 animate-confetti-fall opacity-0"
          style={
            {
              left: `${piece.left}%`,
              backgroundColor: piece.color,
              animationDelay: `${piece.delay}s`,
              animationDuration: `${piece.duration}s`,
              "--confetti-drift": `${piece.drift}px`,
              "--confetti-spin": `${piece.spin}turn`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
