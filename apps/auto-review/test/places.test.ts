import { describe, expect, it } from "vitest";
import { Places } from "../src/evaluations/places";

describe("the places for trials", () => {
  it("become half as many once for all that ran together", () => {
    const places = new Places(8);
    const [first, second] = [places.take(), places.take()];
    expect([first.busy(), places.now]).toEqual([true, 4]);
    expect([second.busy(), places.now]).toEqual([true, 4]);
    expect([places.take().busy(), places.now]).toEqual([true, 2]);
  });

  it("never become none, and say when one alone was too many", () => {
    const places = new Places(3);
    expect([places.take().busy(), places.now]).toEqual([true, 1]);
    expect([places.take().busy(), places.now]).toEqual([false, 1]);
  });

  it("come back one by one, up to as many as are allowed", () => {
    const places = new Places(4);
    places.take().busy();
    const counts = [1, 2, 3].map(() => {
      places.take().done();
      return places.now;
    });
    expect(counts).toEqual([3, 4, 4]);
  });
});
