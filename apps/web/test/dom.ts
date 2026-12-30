import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

/** Answers media queries, such as the one that asks whether the window is wide. */
export const stubMedia = (matches: (media: string) => boolean) =>
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: matches(media),
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));

// jsdom has no layout or pointer capture. Let the real Radix controls mount.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("scrollTo", vi.fn());
  stubMedia(() => false);
  Object.assign(Element.prototype, {
    scrollIntoView() {},
    setPointerCapture() {},
    releasePointerCapture() {},
    hasPointerCapture: () => false,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});
