/** Where in a test chat something was said. */

import { wordsIn, type Moment } from "./moments";
import type { Rated } from "./rated";

/** What stays of a text when all that Markdown, JSON and line breaks do to it is gone. */
export const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const textsOf = (moment: Moment): string[] => {
  if (moment.kind === "answer" || moment.kind === "person") return [moment.text];
  return moment.kind === "call" ? [wordsIn(moment.input), moment.output] : [];
};
const RANK: Partial<Record<Moment["kind"], number>> = { answer: 0, person: 1, call: 2 };

/** Finds where in the chat something was said, preferably in an answer. */
export function finderIn(moments: Moment[]): (quote: string) => string | null {
  const places = moments
    .filter(({ kind }) => kind in RANK)
    .toSorted((a, b) => RANK[a.kind]! - RANK[b.kind]!)
    .map((moment) => ({ id: moment.id, texts: textsOf(moment).map(letters) }));
  return (quote) => {
    const wanted = letters(quote);
    // Two letters stand everywhere.
    if (wanted.length < 3) return null;
    return places.find(({ texts }) => texts.some((text) => text.includes(wanted)))?.id ?? null;
  };
}

/** What the judge says about each place that it quotes. */
export function remarksOf(
  requirements: Rated[],
  find: (quote: string) => string | null,
): Map<string, Rated[]> {
  const remarks = new Map<string, Rated[]>();
  for (const requirement of requirements) {
    if (!requirement.verdict) continue;
    for (const id of new Set(requirement.quotes.map(find)))
      if (id) remarks.set(id, [...(remarks.get(id) ?? []), requirement]);
  }
  return remarks;
}

/** The place of some words within an element, whatever marks and lines lie between them. */
export function rangeOf(element: Element, quote: string): Range | null {
  const wanted = letters(quote);
  if (!wanted) return null;
  const at: { node: Text; offset: number }[] = [];
  let text = "";
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    for (const { index, 0: letter } of node.textContent!.matchAll(/[\p{L}\p{N}]/gu)) {
      // A letter can have more than one in lower case.
      for (const one of letter.toLowerCase()) {
        text += one;
        for (let unit = 0; unit < one.length; unit++)
          at.push({ node: node as Text, offset: index });
      }
    }
  const start = at[text.indexOf(wanted)];
  if (!text.includes(wanted) || !start) return null;
  const end = at[text.indexOf(wanted) + wanted.length - 1]!;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, Math.min(end.offset + 1, end.node.length));
  return range;
}
