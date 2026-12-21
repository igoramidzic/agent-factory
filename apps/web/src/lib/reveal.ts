import type { ExtraProps } from "react-markdown";

type Element = NonNullable<ExtraProps["node"]>;
type Child = Element["children"][number];
type Parent = { children: Child[] };

/**
 * How a reply is revealed. A large chunk eases out over about a second: fast at first, so a
 * reader is never kept waiting, then slow enough at the end to follow. Each word fades in.
 */
export const REVEAL = {
  /** The backlog shrinks by about two thirds in this time. */
  easeMs: 250,
  /** The slowest pace, in characters a second, so the last words never crawl. */
  minPerSecond: 120,
  /** How long a word takes to fade in. Keep in step with `--animate-word`. */
  fadeMs: 400,
  /** A frame longer than this, as in a background tab, counts as this long. */
  maxFrameMs: 100,
};

const SPACE = /\s/g;

/** How much of `text` to show after `shown` characters and another `elapsedMs`. Ends on a word. */
export function nextReveal(shown: number, text: string, elapsedMs: number): number {
  const backlog = text.length - shown;
  if (backlog <= 0) return text.length;
  const ms = Math.min(Math.max(elapsedMs, 0), REVEAL.maxFrameMs);
  const step = Math.max(
    (REVEAL.minPerSecond * ms) / 1000,
    backlog * (1 - Math.exp(-ms / REVEAL.easeMs)),
  );
  const next = Math.min(text.length, shown + Math.max(1, Math.ceil(step)));
  // Never stop inside a word: half a word reads as a typo.
  SPACE.lastIndex = next;
  return SPACE.exec(text)?.index ?? text.length;
}

/**
 * A rehype plugin that puts each word in its own span, so new words can fade in while the
 * ones before them stay. Words that start at `from` or later in the Markdown get `className`.
 * Every word gets a span, faded or not, so a word keeps its element, and its animation, as
 * the reply grows around it.
 */
export function rehypeRevealWords({ from, className }: { from: number; className: string }) {
  function split(node: Child & { type: "text" }, start: number | undefined): Child[] {
    if (!node.value.trim()) return [node];
    const at = node.position?.start.offset ?? start;
    let offset = 0;
    return (node.value.match(/\s*\S+\s*/g) ?? []).map((word) => {
      const fresh = at !== undefined && at + offset >= from;
      offset += word.length;
      return {
        type: "element",
        tagName: "span",
        properties: fresh ? { className: [className] } : {},
        children: [{ type: "text", value: word }],
      };
    });
  }

  function walk(parent: Parent, start: number | undefined) {
    parent.children = parent.children.flatMap((child) => {
      if (child.type === "text") return split(child, start);
      if (child.type === "element") walk(child, child.position?.start.offset ?? start);
      return [child];
    });
  }

  return (tree: Parent) => walk(tree, undefined);
}
