// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SearchBox } from "../src/web/components/filters";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** A search box, and an address that only changes when a test says so. */
function setup() {
  const set = vi.fn();
  const at = (address: string) => (
    <SearchBox label="Find" filters={{ get: () => address || undefined, set }} />
  );
  const { rerender } = render(at(""));
  const box = screen.getByRole<HTMLInputElement>("searchbox");
  return {
    box,
    asked: () => set.mock.calls.map(([changes]) => (changes as { q?: string }).q),
    type: (value: string) => fireEvent.change(box, { target: { value } }),
    pause: () => act(() => void vi.advanceTimersByTime(300)),
    address: (value: string) => rerender(at(value)),
  };
}

it("keeps a key that is pressed before the address has followed", () => {
  const { box, asked, type, pause, address } = setup();
  type("sho");
  pause();
  expect(asked()).toEqual(["sho"]);
  // The router takes its time, and the list is drawn once more meanwhile.
  type("shop");
  address("");
  expect(box.value).toBe("shop");
  address("sho");
  expect(box.value).toBe("shop");
  pause();
  expect(asked()).toEqual(["sho", "shop"]);
});

it("follows an address that changes without typing", () => {
  const { box, asked, type, pause, address } = setup();
  type("shop ");
  pause();
  address("shop");
  expect(box.value).toBe("shop ");
  for (const value of ["bank", "shop", ""]) {
    address(value);
    expect(box.value).toBe(value);
  }
  pause();
  expect(asked()).toEqual(["shop"]);
});
