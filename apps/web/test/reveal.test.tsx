// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "./dom";
import type { TimelineItem } from "../src/lib/activity";
import { nextReveal, REVEAL } from "../src/lib/reveal";
import { Markdown } from "../src/components/markdown";
import { RevealFrom, RevealGrew } from "../src/components/reveal";
import { Timeline } from "../src/components/timeline";

const FRAME = 16;
const words = (count: number) =>
  Array.from({ length: count }, (_, index) => `word${index}`).join(" ");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
});
afterEach(() => {
  vi.useRealTimers();
});

function reply(seq: number, text: string): TimelineItem {
  return { kind: "message", role: "author", conversation: true, seq, at: "2026-12-21", text };
}

function frames(count: number) {
  for (let index = 0; index < count; index++)
    act(() => {
      vi.advanceTimersByTime(FRAME);
    });
}

it("reveals a large chunk quickly at first, then eases out, and ends on whole words", () => {
  const text = words(400);
  const lengths = [0];
  while (lengths.at(-1)! < text.length) lengths.push(nextReveal(lengths.at(-1)!, text, FRAME));
  const steps = lengths.slice(1).map((length, index) => length - lengths[index]!);

  // About a second at 60 frames a second, however large the chunk.
  expect(lengths.length * FRAME).toBeLessThan(1600);
  expect(steps[0]).toBeGreaterThan(steps.at(-2)!);
  for (const length of lengths.slice(1, -1)) expect(text[length]).toBe(" ");
});

it("keeps a slowest pace and never jumps a background tab's backlog in one frame", () => {
  const text = "a b c d e f g h i j k l m n o p";
  expect(nextReveal(0, text, FRAME)).toBeGreaterThan(0);
  expect(nextReveal(0, words(400), 60_000)).toBeLessThan(words(400).length);
  expect(nextReveal(text.length, text, FRAME)).toBe(text.length);
  expect(nextReveal(5, "abc", FRAME)).toBe(3);
});

it("fades in only the words from where the reveal last stood", () => {
  const { container } = render(
    <RevealFrom value={6}>
      <Markdown text={"Hello **brave** new world"} />
    </RevealFrom>,
  );
  const spans = [...container.querySelectorAll("span")];
  expect(spans.map((span) => span.textContent)).toEqual(["Hello ", "brave", " new ", "world"]);
  expect(spans.map((span) => span.className)).toEqual([
    "",
    "motion-safe:animate-word",
    "motion-safe:animate-word",
    "motion-safe:animate-word",
  ]);

  render(<Markdown text="Hello world" />);
  expect(screen.getByText("Hello world")).toBeInstanceOf(HTMLParagraphElement);
});

it("reveals a reply that arrives while the chat is open, and keeps the reader at the end", () => {
  const history = reply(1, "Earlier answer.");
  const grew = vi.fn();
  const text = words(60);
  const view = (items: TimelineItem[]) => (
    <RevealGrew value={grew}>
      <Timeline items={items} live />
    </RevealGrew>
  );
  const { container, rerender } = render(view([history]));
  expect(screen.getByText("Earlier answer.")).toBeInstanceOf(HTMLParagraphElement);

  rerender(view([history, reply(2, text)]));
  const paragraphs = () => [...container.querySelectorAll("p")].map((p) => p.textContent);
  expect(paragraphs()).toEqual(["Earlier answer."]);

  frames(3);
  const partial = paragraphs()[1]!;
  expect(partial.length).toBeGreaterThan(0);
  expect(partial.length).toBeLessThan(text.length);
  expect(text.startsWith(partial)).toBe(true);
  expect(container.querySelector(".motion-safe\\:animate-word")).not.toBeNull();
  expect(grew).toHaveBeenCalled();

  frames(Math.ceil((1600 + REVEAL.fadeMs) / FRAME));
  // Once every word has faded in, the reply is plain text again.
  expect(screen.getByText(text)).toBeInstanceOf(HTMLParagraphElement);
  expect(container.querySelector("p span")).toBeNull();
});

it("lets early words settle while a reply keeps streaming faster than a word fades", () => {
  const { container, rerender } = render(<Timeline items={[]} live />);
  for (let count = 1; count <= 80; count++) {
    rerender(<Timeline items={[reply(1, words(count))]} live />);
    frames(1);
  }
  const spans = [...container.querySelectorAll("p span")];
  expect(spans[0]?.textContent).toBe("word0 ");
  expect(spans[0]?.className).toBe("");
  expect(container.querySelectorAll(".motion-safe\\:animate-word").length).toBeLessThan(40);
});

it("shows a new reply at once when the reader prefers less motion", () => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media === "(prefers-reduced-motion: reduce)",
    addEventListener() {},
    removeEventListener() {},
  }));
  const { rerender } = render(<Timeline items={[]} live />);
  rerender(<Timeline items={[reply(1, "All of it, straight away.")]} live />);
  expect(screen.getByText("All of it, straight away.")).toBeInstanceOf(HTMLParagraphElement);
});
